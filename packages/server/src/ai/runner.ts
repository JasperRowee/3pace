import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { type AiEngineId, type AppBootstrapSnapshot, type Bot, type BotTurnPhase, type FileContextCapsule, type LiveTaskBlindResult, type LiveTaskCardPayload, type Message, type TaskLineItem, type ThreadSummary, type WorkflowExecutionMode, mapWorkflowEffortToNative } from "@3pace/shared";
import { saveUploadedAttachment } from "../attachments.ts";
import { clearOrCompactThread, pushBotTurnStatusToP2pIfRegistered, pushMessageToP2pIfRegistered } from "../chat-engine.ts";
import type { ThreePaceStore } from "../db.ts";
import { getActiveKernelBridge, type BridgeTurnEndOptions } from "../kernel-bridge.ts";
import { makeId } from "../permissions.ts";
import { gateLegacyCapsule, renderResolvedCapsules, resolveExecutionCapsules } from "../file-center-guards.ts";
import { type WorkerCustomRunner, abortTaskLineWorkers, removeTaskNeedsYouInDraft, spawnWorkers, upsertTaskNeedsYouInDraft } from "../runtime/assignments.ts";
import { hasConnectedComposioEmailSync, resolveComposioEmailConnected } from "../runtime/composio.ts";
import { classifyMessagePushKind, notifyPairedMobiles, shouldSkipMutedGroupNotification } from "../runtime/push-notify.ts";
import { loadUserSettings } from "../runtime/settings-store.ts";
import { detectPromptScoreboardDomain, normalizeRhythmModelTierToId, resolveAdaptiveWorkerTier, resolveModelForTier, resolveTopModelsForTier } from "./aa-sync.ts";
import { isCadencePreviewEnabled, runCadencePreview } from "./cadence-preview.ts";
import { getEngineStatuses } from "./engines.ts";
import { type CliEngineId, type CliToolEvent, type LlmTokenUsage, dedupeRepeatedFinalText, deduplicateRepeatedBotReply, runLocalOpenAiStream, runOllamaStream } from "./stream-exec.ts";
import { type ScopedDiscussionState, type TurnPermissionMode, isApprovalTierPermissionMode, resolveTurnPolicy } from "../chat/turn-policy.ts";
import { type ThinkingHeartbeatHandle, createTurnPidTracker, isPreservedInteractiveCardPhase, startThinkingHeartbeat } from "./turn-runtime.ts";
import { type CollabMcpBridgeConfig, type ResolvedChildNodeBinary, ensureAntigravityCollabMcpRegistered, ensureGeminiCollabMcpRegistered, prepareCollabMcpBridge, resolveEffectiveExecutionDirs, resolveNodeBinaryForChild, resolveThreadExecutionWorkspace } from "./mcp-bridge.ts";
import { MAX_RECORDED_TOOL_CALLS, MAX_TASK_LINES, type ParsedWorkflowPlan, attachToolCallsSnapshot, buildMandatoryWorkflowDirective, buildSilentPlanningPrompt, emitTurnCompleteOnce, ensureLiveTaskCardForP2pInDraft, finalizeMessageLiveTaskCard, hasActiveLiveWorkers, isReadOnlyQueryPrompt, isWorkflowOrchestratedTurn, markRunningSubagentStepsDoneInDraft, markRunningToolCallsDone, mirrorStepsToLiveTaskCardInDraft, normalizeSyncedToolName, parseStructuredWorkflowPlan, parseToolStatus, recordToolStatusOnRun, resolveBotAutoApprove, resolveEffectiveWorkflowTopMode, resolveTurnWorkflowSnapshot, settleLinkedLiveTaskCardMessagesInDraft, shouldEnforceWorkflowEngine, syncAutoPhaseStepsInDraft, syncLiveTaskCardToolCallsInDraft, syncToolEventToTaskLineInDraft, updateTaskLineOnCompletion } from "./workflow-mirror.ts";
import { type CliSessionSlot, buildCrossEngineIncrementalSyncBlock, clearBotCliSessions, clearBotCliSessionsForThread, clearCliSessionSlot, clearStaleAntigravityCliSessions, cliSessionKey, deleteCliSessionSlot, getCliSessionSlot, setCliSessionSlot, supportsCliSessionResume } from "./cli-sessions.ts";
import { AUTO_COMPACT_WATERMARK_RATIO, CODEX_EXECUTION_IRON_RULE, type SplitPromptContext, THREEPACE_PLATFORM_HANDBOOK, autoMatchRelevantSkills, buildDynamicTurnContext, buildLiveEmailCapabilityDirective, buildSplitPromptContext, buildSystemContext, extractRawUserRequest, getModelContextWindowTokens, recordSkillUsage, releaseLeadAfterTurnInDraft, resolveLocalServerPort, shouldAutoCompactContext } from "./prompt-context.ts";
import { BUILTIN_AGENTIC_TOOLS, createBuiltinAgenticToolExecutor } from "./agentic-tools.ts";
import {
  type RecordedToolCall,
  type MessageWithToolCalls,
  type TurnCompleteInfo,
  type TurnWorkflowSnapshot,
  type ActiveRun,
  endKernelTurnForRun,
  P2P_KEEPALIVE_INTERVAL_MS,
  activeBotTurnMeta,
  appendBotDebugLog,
  syncActiveBotTurnMetaTools,
  collectBotStatusTelemetry,
  extractDocRefsFromToolResult,
  mergeDocRefs,
  attachDocRefsSnapshot,
  scheduleP2pTaskCardPush,
  activeRuns,
  STARTUP_WATCHDOG_MS,
  DM_BURST_STEER_WINDOW_MS,
  DM_BURST_DEDUPE_WINDOW_MS,
  lastCompletedDmTurnByKey,
  MAX_RUN_DURATION_MS,
  STATUS_THROTTLE_MS,
  isSilentSuppressedOutput,
  isEmptyFinalizedBotMessage,
  terminateRunGracefully,
  steerThreadAiRun,
  registerRunControlHost,
} from "./run-control.ts";
import { runSinglePrompt } from "./single-prompt.ts";

registerRunControlHost({
  pushMessageToP2pIfRegistered,
  abortTaskLineWorkers,
  removeTaskNeedsYouInDraft,
});

export {
  type RecordedToolCall,
  type MessageWithToolCalls,
  type TurnCompleteInfo,
  type TurnWorkflowSnapshot,
  type ActiveRun,
  type ActiveWorkerSnapshot,
  sanitizeDebugLine,
  appendBotDebugLog,
  getActiveWorkerSnapshot,
  collectBotStatusTelemetry,
  getLocalBotRuntimeDebug,
  stopLocalBotTurn,
  extractDocRefsFromToolResult,
  mergeDocRefs,
  scheduleP2pTaskCardPush,
  activeRunRequester,
  recordDocRefsForActiveRun,
  listActiveLocalBotProcesses,
  reconcileGhostBusyBots,
  isThreadAiRunActive,
  getActiveAiRunCount,
  listActiveAiRuns,
  getActiveTurnWorkflowSnapshot,
  stopAiRunByTaskLineId,
  isSilentSuppressedOutput,
  stopThreadAiRun,
  steerThreadAiRun,
  stopAllAiRuns,
} from "./run-control.ts";
export { runSinglePrompt } from "./single-prompt.ts";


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



export const CODEX_AUTO_CONTINUE_PROMPT =
  "检测到仍有未完成步骤或未完成验收，请不要停下询问，直接继续完成所有剩余工作并验证通过后给出最终结果。";

export type NativeRelayMessageInput = {
  readonly id?: string;
  readonly role: "user" | "bot" | "assistant" | "system";
  readonly kind?: string;
  readonly text?: string | null;
};

type NativeThreadWithEngineState = ThreadSummary & {
  lastNativeEngine?: string | null;
};

const NATIVE_CROSS_MODEL_RELAY_MAX_MESSAGES = 40;
const NATIVE_CROSS_MODEL_RELAY_MAX_CHARS = 32_000;
const lastNativeEngineByThread = new Map<string, string>();

/**
 * Pure cross-model context relay for nativeRawSession threads.
 * Builds a clean `User / Assistant` conversation history prefix with ZERO 3pace system prompt,
 * persona, or rules so switching CLI engines mid-conversation (e.g. Claude -> Codex -> Antigravity)
 * never loses context and never passes an incompatible `--resume` session ID.
 */
export function buildNativeCrossModelRelayPrompt(
  messages: readonly NativeRelayMessageInput[] | undefined | null,
  currentUserPrompt: string,
  opts?: {
    excludeMessageIds?: readonly (string | undefined | null)[];
    maxMessages?: number;
    maxChars?: number;
  },
): string {
  const cleanCurrent = currentUserPrompt.trim();
  if (!messages || messages.length === 0) {
    return currentUserPrompt;
  }
  const excluded = new Set(
    (opts?.excludeMessageIds ?? []).filter(
      (id): id is string => typeof id === "string" && id.length > 0,
    ),
  );
  const maxMessages = opts?.maxMessages ?? NATIVE_CROSS_MODEL_RELAY_MAX_MESSAGES;
  const maxChars = opts?.maxChars ?? NATIVE_CROSS_MODEL_RELAY_MAX_CHARS;

  const eligible: Array<{ speaker: "User" | "Assistant"; text: string }> = [];
  for (const m of messages) {
    if (!m) continue;
    if (m.id && excluded.has(m.id)) continue;
    if (m.role === "system" || m.kind === "system") continue;
    const text = typeof m.text === "string" ? m.text.trim() : "";
    if (!text) continue;
    const speaker: "User" | "Assistant" = m.role === "user" ? "User" : "Assistant";
    eligible.push({ speaker, text });
  }

  if (eligible.length === 0) {
    return currentUserPrompt;
  }

  const recentSlice = eligible.slice(-maxMessages);
  const selectedLines: string[] = [];
  let charBudget = maxChars;
  for (let i = recentSlice.length - 1; i >= 0; i -= 1) {
    const entry = recentSlice[i]!;
    const formatted = `${entry.speaker}: ${entry.text}`;
    if (selectedLines.length > 0 && formatted.length + 2 > charBudget) {
      break;
    }
    selectedLines.unshift(formatted);
    charBudget -= formatted.length + 2;
  }

  if (selectedLines.length === 0) {
    return currentUserPrompt;
  }

  if (!cleanCurrent) {
    return selectedLines.join("\n\n");
  }
  return `${selectedLines.join("\n\n")}\n\nUser: ${cleanCurrent}`;
}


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
    const threadForStart = snap.threads.find((t) => t.id === params.threadId);
    const isNativeRawStart = Boolean(threadForStart?.nativeRawSession || params.bot.nativeRawSession);
    const wfTurn =
      !isNativeRawStart &&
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
        // Once a real CLI process is spawned, delegate execution liveness to its native harness.
        markStartupActivity();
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
  const isNativeRawSession = Boolean(activeThreadForTurn?.nativeRawSession || params.bot.nativeRawSession);
  const nativeAttachMcp =
    activeThreadForTurn?.nativeAttachMcp !== undefined
      ? activeThreadForTurn.nativeAttachMcp !== false
      : params.bot.nativeAttachMcp !== false;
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
      if (!isNativeRawSession && !emailReady) {
        emailReady = await resolveComposioEmailConnected(store).catch(() => false);
        if (emailReady && !systemContext.includes("[3pace 实时邮箱读取已就绪]")) {
          systemContext = `${systemContext}\n\n${buildLiveEmailCapabilityDirective()}`;
        }
      }
      let effectiveRunPromptForModel = isNativeRawSession ? effectivePrompt : runPromptForModel;
      const currentNativeEngine =
        activeThreadForTurn?.nativeEngine ?? params.bot.nativeEngine ?? params.bot.engine;
      if (isNativeRawSession) {
        const persistedLastNativeEngine =
          (activeThreadForTurn as NativeThreadWithEngineState | undefined)?.lastNativeEngine ?? null;
        const prevNativeEngine =
          persistedLastNativeEngine ?? lastNativeEngineByThread.get(params.threadId) ?? null;
        const nativeEngineSwitched = Boolean(
          prevNativeEngine && prevNativeEngine !== currentNativeEngine,
        );
        const cliSessionBotIdForNative =
          sessionRole === "front" ? `${params.bot.id}::front` : params.bot.id;
        const isCliNativeEngine =
          currentNativeEngine === "claude" ||
          currentNativeEngine === "codex" ||
          currentNativeEngine === "gemini" ||
          currentNativeEngine === "antigravity" ||
          currentNativeEngine === "antigravity-acp";
        const existingNativeSlot =
          !nativeEngineSwitched &&
          isCliNativeEngine &&
          supportsCliSessionResume(currentNativeEngine)
            ? (getCliSessionSlot(
                store.dataDir,
                params.threadId,
                cliSessionBotIdForNative,
                currentNativeEngine,
                params.bot.accountProfileId ??
                  (currentNativeEngine === "antigravity-acp"
                    ? "default_antigravity"
                    : `default_${currentNativeEngine}`),
              ) ??
                getCliSessionSlot(
                  store.dataDir,
                  params.threadId,
                  cliSessionBotIdForNative,
                  currentNativeEngine,
                ))
            : undefined;

        if (nativeEngineSwitched) {
          clearBotCliSessionsForThread(params.threadId, store.dataDir);
          effectiveRunPromptForModel = buildNativeCrossModelRelayPrompt(
            snapForCtx.messagesByThread[params.threadId],
            effectivePrompt,
            { excludeMessageIds: [params.userMsg.id, placeholder.id] },
          );
          appendBotDebugLog(
            params.bot.id,
            `[native:cross-model-relay] engine switched ${prevNativeEngine} -> ${currentNativeEngine}; cleared prior CLI resume slots and relayed pure User/Assistant history`,
          );
        } else if (!existingNativeSlot?.sessionId) {
          effectiveRunPromptForModel = buildNativeCrossModelRelayPrompt(
            snapForCtx.messagesByThread[params.threadId],
            effectivePrompt,
            { excludeMessageIds: [params.userMsg.id, placeholder.id] },
          );
        }
      }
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
        !isNativeRawSession &&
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
              systemContext: isNativeRawSession ? "" : systemContext,
              dynamicContext: isNativeRawSession ? "" : splitCtx.dynamicContext,
              resumeDynamicContext: isNativeRawSession ? "" : splitCtx.resumeDynamicContext,
              userPrompt: effectiveRunPromptForModel,
              threadId: params.threadId,
              readOnly: turnReadOnly,
              ...(isNativeRawSession
                ? {
                    rawPromptMode: true,
                    disableCollabMcp: !nativeAttachMcp,
                  }
                : {}),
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
      if (isNativeRawSession && !run.aborted && !run.controller.signal.aborted && !store.isClosed) {
        lastNativeEngineByThread.set(params.threadId, currentNativeEngine);
        try {
          store.mutate("native_last_engine", (snap) => {
            const t = snap.threads.find((item) => item.id === params.threadId) as
              | NativeThreadWithEngineState
              | undefined;
            if (t) {
              t.lastNativeEngine = currentNativeEngine;
            }
          });
        } catch {
          // ignore if store closing
        }
      }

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
        !isNativeRawSession &&
        process.env.THREE_PACE_FORCE_CODEX_AUTO_CONTINUE === "1" &&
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
          ? "启动阶段无响应，已自动中断，可点击继续重试"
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
