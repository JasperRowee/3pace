import fs from "node:fs";
import type { IncomingMessage } from "node:http";
import os from "node:os";
import path from "node:path";
import {
  type AccountQuotaGuard,
  type AiEngineId,
  type ArenaMediaKind,
  type AssistantHeartbeatConfig,
  type Bot,
  type ChatAttachment,
  type DocItem,
  type EventTriggerRule,
  type InboxEmailThreadMessage,
  type InboxItem,
  type InterviewQuestion,
  type LiveTaskCardPayload,
  type LiveTaskWorkerSlot,
  type Message,
  type ScriptRoutineConfig,
  type SkillItem,
  type WorkflowExecutionMode,
  type WorkflowNetDefinition,
  compileSkillForModel,
} from "@3pace/shared";
import {
  type AddEngineAccountInput,
  type SaveEngineConfigInput,
  type UpdateEngineAccountInput,
  addEngineAccount,
  deleteEngineAccount,
  getEngineStatuses,
  launchEngineAccountLogin,
  refreshLiveEngineQuotas,
  renameEngineAccount,
  saveEngineConfig,
  setActiveEngineAccount,
  updateEngineAccount,
} from "./ai/engines.ts";
import {
  loadModelTierRouting,
  resetModelTierRouting,
  saveModelTierRouting,
} from "./ai/aa-sync.ts";
import {
  type CreateArenaV2SessionInput,
  addArenaPromptBankItem,
  adoptModelLabRunOutput,
  approveArenaV2Contestant,
  computeModelLabLeaderboard,
  createAndStartArenaV2Session,
  deleteArenaPromptBankItem,
  deleteArenaV2Session,
  deleteModelLabRun,
  getArenaV2Session,
  listArenaPromptBank,
  listArenaV2Sessions,
  listModelLabRuns,
  revealArenaV2Session,
  setArenaV2SessionRankingExclusion,
  stopArenaV2Contestant,
  submitArenaV2HumanScores,
} from "./ai/model-lab-arena.ts";
import { resolveThreadExecutionWorkspace, runSinglePrompt, stopThreadAiRun } from "./ai/runner.ts";
import { resolveActivePermissionProfile } from "./chat/turn-policy.ts";
import {
  compileAndDispatchWorkflow,
  patchProposedWorkflow,
  proposeWorkflow,
  resolveWorkflowApprovalGate,
  startProposedWorkflow,
  steerWorkflow,
  stopWorkflow,
} from "./runtime/workflow-compiler.ts";
import { saveUploadedAttachment } from "./attachments.ts";
import { dispatchMiniAppDomCommand, type MiniAppDomAction } from "./tool-miniapp-ops.ts";
import { continueStoppedBotMessage, dispatchBotToThread, postThreadMessage, pushMessageToP2pIfRegistered, unlockThreadOneShotGreenlight } from "./chat-engine.ts";
import type { ThreePaceStore } from "./db.ts";
import { type WorkspaceImportOptions, importWorkspaceBackupReadOnly } from "./migrate.ts";
import {
  createCloudSyncShare,
  getPublicCloudSyncConfig,
  revokeCloudSyncShare,
  runCloudSyncNow,
  testCloudSyncConnection,
  updateCloudSyncConfig,
} from "./p2p/cloud-sync.ts";
import type { IrohP2pEngine } from "./p2p/iroh.ts";
import { createActionCardAndNeedsYou, makeId } from "./permissions.ts";
import {
  isImPluginId,
  listImPlugins,
  queryImPluginMessages,
} from "./runtime/im-plugins.ts";
import { getCachedAccountsRiskCheck, runAccountsRiskCheck } from "./runtime/account-risk-check.ts";
import { listArenaSolveChallenges, verifyArenaSolveSubmission } from "./runtime/arena-solve.ts";
import { handleMailHubApi } from "./runtime/mail-hub.ts";
import { connectDirectApp, disconnectDirectApp, listDirectApps } from "./runtime/direct-apps.ts";
import { loadSentMailSync } from "./runtime/assistant-watchlist.ts";
import {
  addHeartbeatFeedbackRule,
  loadAssistantHeartbeatConfig,
  manageAssistantHeartbeat,
  normalizeInboxItemBucket,
  runAssistantHeartbeatOnce,
  saveAssistantHeartbeatConfig,
  sendAssistantTestBriefing,
  type ExtendedAssistantHeartbeatConfig,
  type HeartbeatCustomCheck,
  type ManageHeartbeatInput,
} from "./runtime/assistant-heartbeat.ts";
import {
  execRealProcessCommand,
  getThreadTerminalActivities,
  recordTerminalActivity,
} from "./runtime/process-runner.ts";
import {
  closeTerminalSession,
  createTerminalSession,
  listTerminalSessions,
  readTerminalOutput,
  resizeTerminalSession,
  signalTerminalSession,
  writeTerminalSession,
} from "./runtime/pty-sessions.ts";
import { scanSkillSecurity } from "./runtime/skill-security.ts";
import {
  type LiveBrowserActionPayload,
  captureLiveBrowserScreenshot,
  createBrowserProfile,
  dispatchLiveBrowserAction,
  getLiveBrowserCookies,
  getLiveBrowserRoomUrl,
  getLiveBrowserStatus,
  launchLiveBrowser,
  listBrowserProfiles,
  navigateLiveBrowser,
  openLiveBrowserHeaded,
  stopLiveBrowser,
} from "./runtime/live-browser.ts";
import { classifySensitiveBrowserAction } from "./runtime/browser-sensitive-guard.ts";
import { savePersistentMemory, type SaveMemoryAction, type SaveMemoryScope } from "./runtime/memory-ops.ts";
import {
  cancelInterviewSession,
  commitDesignSpec,
  getInterviewSession,
  startInterviewSession,
  submitInterviewAnswers,
} from "./runtime/interview.ts";
import {
  createGuardrailFromMistake,
  deleteGuardrailRule,
  toggleGuardrailRule,
} from "./runtime/guardrails.ts";
import {
  advanceLoopRoundWithVerify,
  getActiveRuntimeJobs,
  prepareLoopsForRestart,
  startThreadLoop,
} from "./runtime/loop-engine.ts";
import {
  createEventTrigger,
  createScriptRoutine,
  deleteEventTrigger,
  deleteScriptRoutine,
  listEventTriggers,
  listScriptRoutines,
  patchEventTrigger,
  patchScriptRoutine,
  runScriptRoutine,
} from "./runtime/script-routines.ts";
import {
  type DynamicLegoBlockSpec,
  type WorkflowNetAgentExecutor,
  cancelWorkflowNetRun,
  createWorkflowNet,
  deleteWorkflowNet,
  distillWorkflowNetFromThread,
  generateWorkflowNetFromPrompt,
  getWorkflowNetRun,
  listWorkflowNetRuns,
  listWorkflowNets,
  resolveOrCreateDynamicWorkflowNet,
  resolveWorkflowNetGate,
  startEphemeralWorkflowNetRun,
  startWorkflowNetRun,
  updateWorkflowNet,
} from "./runtime/workflow-net.ts";
import {
  composioToolkitsApiBase,
  getComposioStatus,
  hasConnectedComposioEmailSync,
  loadComposioConfig,
  relayComposioMcp,
} from "./runtime/composio.ts";
import {
  getSiteCredential,
  listSiteCredentials,
  normalizeCredentialOrigin,
  removeSiteCredential,
  saveSiteCredential,
  storeCredentialAndIssueRef,
} from "./runtime/credential-vault.ts";
import {
  AUTO_OTP_PERMISSION_KV_KEY,
  type OtpChallengeKey,
  createStoreOtpResolverDeps,
  otpChallengeLedger,
  resolveBoundOtp,
  resolveOtp,
} from "./runtime/otp-resolver.ts";
import { resolveRequestActor, type VaultActor } from "./vault/doc-access.ts";
import type { RemoteAccessConfig } from "./runtime/remote-access.ts";
import {
  type LoginChallengeField,
  createEmailSendConfirmCard,
  createLoginChallengeCard,
  invokeRegisteredTool,
} from "./tool-registry.ts";
import {
  allocateWorktree,
  getWorktreeDiff,
  listWorktrees,
  mergeWorktree,
  removeWorktree,
} from "./runtime/worktree-guard.ts";
import { createWakeup } from "./runtime/wakeups.ts";
import {
  MediaDirectorError,
  type StoryboardSceneInput,
  detectMediaCapabilities,
  generateStoryboardFrame,
  renderStoryboardToMp4,
} from "./runtime/media-director.ts";
import type { P2pSyncCoordinator } from "./p2p/sync.ts";
import {
  materializeDocFilePath,
  scheduleFilesMirrorSync,
  syncFilesMirror,
} from "./runtime/files-mirror.ts";
import {
  type SpawnClaimTaskInput,
  type SpawnWorkerSpec,
  type SpawnWorkersInput,
  addMidFlightTaskToTaskCard,
  adoptBlindContender,
  approveLiveTaskCard,
  cancelLiveTaskCard,
  createAssignments,
  listAssignments,
  notifyAssignmentOutcome,
  patchLiveTaskCard,
  saveBlindReferenceToModelLab,
  spawnWorkers,
  stopTaskLineById,
} from "./runtime/assignments.ts";

export interface LoginChallengeSubmission {
  ok: boolean;
  values: Record<string, string>;
  otpFetched: boolean;
  credRefId?: string;
  origin?: string;
  maskedUsername?: string;
}

const pendingLoginChallengeWaiters = new Map<string, (res: LoginChallengeSubmission) => void>();

/**
 * Registers an in-memory promise waiting for the user to submit a login_challenge card.
 * Submitted credentials are delivered strictly in memory and never persisted.
 */
export function waitForLoginChallenge(
  cardId: string,
  timeoutMs = 120_000,
): Promise<LoginChallengeSubmission | null> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (val: LoginChallengeSubmission | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      pendingLoginChallengeWaiters.delete(cardId);
      resolve(val);
    };
    const timer = setTimeout(() => finish(null), Math.max(500, timeoutMs));
    timer.unref?.();
    pendingLoginChallengeWaiters.set(cardId, (res) => finish(res));
  });
}

const CARD_GMAIL_TIMEOUT_MS = 8_000;

async function executeComposioAppTool(
  store: ThreePaceStore,
  appSlug: string,
  toolSlug: string,
  toolArgs: Record<string, unknown>,
  preferredAccountId?: string,
): Promise<{ ok: boolean; connected: boolean; data?: unknown; error?: string }> {
  const status = await Promise.race([
    getComposioStatus(store),
    new Promise<null>((resolve) => {
      const t = setTimeout(() => resolve(null), CARD_GMAIL_TIMEOUT_MS);
      t.unref?.();
    }),
  ]);
  if (!status || !status.configured) {
    return { ok: false, connected: false, error: `Composio 未配置，无法调用 ${appSlug}` };
  }
  const targetApp = status.apps.find((a) => a.slug === appSlug);
  if (!targetApp || !targetApp.connected) {
    return { ok: false, connected: false, error: `Composio ${appSlug} 未连接，请先在「连接应用」中授权 ${appSlug}` };
  }

  const cfg = loadComposioConfig(store);
  const apiKey = cfg.apiKey?.trim() || process.env.COMPOSIO_API_KEY?.trim() || "";
  const activeAcc =
    (preferredAccountId
      ? targetApp.accounts.find(
          (a) => a.id === preferredAccountId || a.connectedAccountId === preferredAccountId,
        )
      : undefined) ??
    targetApp.accounts.find((a) => a.status === "connected") ??
    targetApp.accounts[0];
  const userId = activeAcc?.userId || cfg.userId;
  const connectedAccountId = activeAcc?.connectedAccountId || undefined;

  let lastError = "";
  if (apiKey) {
    try {
      const executeUrl = `${composioToolkitsApiBase()}/tools/execute/${encodeURIComponent(toolSlug)}`;
      const res = await fetch(executeUrl, {
        method: "POST",
        signal: AbortSignal.timeout(CARD_GMAIL_TIMEOUT_MS),
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
          "x-api-key": apiKey,
        },
        body: JSON.stringify({
          user_id: userId,
          ...(connectedAccountId ? { connected_account_id: connectedAccountId } : {}),
          arguments: toolArgs,
        }),
      });
      const text = await res.text();
      let parsed: unknown = {};
      if (text.trim()) {
        try {
          parsed = JSON.parse(text);
        } catch {
          parsed = { raw: text.slice(0, 300) };
        }
      }
      if (res.ok) {
        const obj = parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null;
        if (obj?.successful === false || (typeof obj?.error === "string" && obj.error.trim())) {
          lastError = String(obj.error ?? `Composio ${appSlug} tool returned unsuccessful`);
        } else {
          return { ok: true, connected: true, data: parsed };
        }
      } else {
        lastError = `HTTP ${res.status}`;
      }
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
    }
  }

  // Fallback to Composio Tool Router MCP tools/call
  try {
    const rpcRes = await Promise.race([
      relayComposioMcp(store, {
        jsonrpc: "2.0",
        id: `card_${toolSlug}_${Date.now()}`,
        method: "tools/call",
        params: {
          name: toolSlug,
          arguments: toolArgs,
        },
      }),
      new Promise<never>((_, reject) => {
        const t = setTimeout(() => reject(new Error("Composio MCP timeout")), CARD_GMAIL_TIMEOUT_MS);
        t.unref?.();
      }),
    ]);
    const rpcObj = rpcRes && typeof rpcRes === "object" ? (rpcRes as Record<string, unknown>) : null;
    if (rpcObj?.error) {
      const errDetail =
        typeof rpcObj.error === "string"
          ? rpcObj.error
          : typeof (rpcObj.error as Record<string, unknown>).message === "string"
            ? String((rpcObj.error as Record<string, unknown>).message)
            : "MCP tool error";
      return { ok: false, connected: true, error: errDetail };
    }
    return { ok: true, connected: true, data: rpcRes };
  } catch (err) {
    const mcpErr = err instanceof Error ? err.message : String(err);
    return { ok: false, connected: true, error: lastError || mcpErr };
  }
}

async function executeComposioGmailTool(
  store: ThreePaceStore,
  toolSlug: string,
  toolArgs: Record<string, unknown>,
  preferredAccountId?: string,
): Promise<{ ok: boolean; connected: boolean; data?: unknown; error?: string }> {
  return executeComposioAppTool(store, "gmail", toolSlug, toolArgs, preferredAccountId);
}

function extractSentEmailMessageId(payload: unknown): string | null {
  if (!payload || typeof payload !== "object") return null;
  const obj = payload as Record<string, unknown>;
  const candidates = [
    obj.messageId,
    obj.message_id,
    obj.id,
    (obj.data as Record<string, unknown> | undefined)?.messageId,
    (obj.data as Record<string, unknown> | undefined)?.message_id,
    (obj.data as Record<string, unknown> | undefined)?.id,
    (obj.result as Record<string, unknown> | undefined)?.id,
  ];
  for (const c of candidates) {
    if (typeof c === "string" && c.trim()) return c.trim();
  }
  return null;
}

export interface ExtRouteResult {
  handled: boolean;
  status?: number;
  payload?: unknown;
  binaryBuffer?: Buffer;
  contentType?: string;
  headers?: Record<string, string>;
}

interface DynamicMediaGenModule {
  listAvailableMediaCapabilities?: (dataDir: string) => unknown;
  generateImage?: (...args: unknown[]) => Promise<unknown>;
  generateVideo?: (...args: unknown[]) => Promise<unknown>;
}

async function loadMediaGenModuleSafe(): Promise<DynamicMediaGenModule | null> {
  try {
    const specifier = "./ai/media-gen.ts";
    const mod = (await import(specifier)) as DynamicMediaGenModule;
    return mod ?? null;
  } catch {
    return null;
  }
}

const MAX_PREVIEW_TEXT_BYTES = 512 * 1024;

const PREVIEW_MIME_BY_EXT: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".bmp": "image/bmp",
  ".avif": "image/avif",
  ".pdf": "application/pdf",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".mov": "video/quicktime",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".m4a": "audio/mp4",
  ".ogg": "audio/ogg",
  ".txt": "text/plain; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
  ".markdown": "text/markdown; charset=utf-8",
  ".csv": "text/csv; charset=utf-8",
  ".tsv": "text/tab-separated-values; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".xml": "application/xml; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".cjs": "text/javascript; charset=utf-8",
  ".ts": "text/plain; charset=utf-8",
  ".tsx": "text/plain; charset=utf-8",
  ".jsx": "text/plain; charset=utf-8",
  ".py": "text/plain; charset=utf-8",
  ".rs": "text/plain; charset=utf-8",
  ".go": "text/plain; charset=utf-8",
  ".java": "text/plain; charset=utf-8",
  ".c": "text/plain; charset=utf-8",
  ".cpp": "text/plain; charset=utf-8",
  ".h": "text/plain; charset=utf-8",
  ".sh": "text/plain; charset=utf-8",
  ".yaml": "text/yaml; charset=utf-8",
  ".yml": "text/yaml; charset=utf-8",
  ".toml": "text/plain; charset=utf-8",
  ".sql": "text/plain; charset=utf-8",
  ".log": "text/plain; charset=utf-8",
  ".ini": "text/plain; charset=utf-8",
  ".env": "text/plain; charset=utf-8",
  ".zip": "application/zip",
};

const PREVIEW_TEXT_EXTENSIONS = new Set([
  ".txt",
  ".md",
  ".markdown",
  ".csv",
  ".tsv",
  ".json",
  ".xml",
  ".html",
  ".htm",
  ".css",
  ".js",
  ".mjs",
  ".cjs",
  ".ts",
  ".tsx",
  ".jsx",
  ".py",
  ".rs",
  ".go",
  ".java",
  ".c",
  ".cpp",
  ".h",
  ".sh",
  ".yaml",
  ".yml",
  ".toml",
  ".sql",
  ".log",
  ".ini",
  ".env",
  ".svg",
]);

function inferPreviewMime(filename: string, fallbackMime?: string): string {
  const ext = path.extname(filename).toLowerCase();
  if (ext && PREVIEW_MIME_BY_EXT[ext]) return PREVIEW_MIME_BY_EXT[ext]!;
  if (fallbackMime && fallbackMime.trim() && fallbackMime !== "application/octet-stream") {
    return fallbackMime.trim();
  }
  return "application/octet-stream";
}

function isTextPreviewable(filename: string, mimeType: string): boolean {
  const ext = path.extname(filename).toLowerCase();
  if (PREVIEW_TEXT_EXTENSIONS.has(ext)) return true;
  const lower = mimeType.toLowerCase();
  return (
    lower.startsWith("text/") ||
    lower.includes("json") ||
    lower.includes("xml") ||
    lower.includes("javascript") ||
    lower.includes("yaml")
  );
}

function getAllowedPreviewRoots(store: ThreePaceStore): string[] {
  const roots = new Set<string>();
  const addRoot = (raw: string | undefined) => {
    if (!raw || !raw.trim()) return;
    const resolved = path.resolve(raw);
    roots.add(resolved);
    if (fs.existsSync(resolved)) {
      try {
        roots.add(fs.realpathSync(resolved));
      } catch {
        // ignore
      }
    }
  };
  addRoot(store.dataDir);
  for (const folder of store.getSnapshot().mountedFolders) {
    addRoot(folder.rootPath);
  }
  return Array.from(roots);
}

function isPreviewPathAllowed(targetPath: string, allowedRoots: string[]): boolean {
  const resolved = path.resolve(targetPath);
  for (const root of allowedRoots) {
    if (resolved === root || resolved.startsWith(root + path.sep)) return true;
  }
  return false;
}

function readTruncatedTextFile(filePath: string): { textContent: string; truncated: boolean; sizeBytes: number } {
  const stat = fs.statSync(filePath);
  const bytesToRead = Math.min(stat.size, MAX_PREVIEW_TEXT_BYTES + 1);
  const buf = Buffer.alloc(bytesToRead);
  const fd = fs.openSync(filePath, "r");
  let bytesRead = 0;
  try {
    bytesRead = fs.readSync(fd, buf, 0, bytesToRead, 0);
  } finally {
    fs.closeSync(fd);
  }
  const truncated = stat.size > MAX_PREVIEW_TEXT_BYTES || bytesRead > MAX_PREVIEW_TEXT_BYTES;
  const slice = buf.subarray(0, Math.min(bytesRead, MAX_PREVIEW_TEXT_BYTES));
  return {
    textContent: slice.toString("utf8"),
    truncated,
    sizeBytes: stat.size,
  };
}

function truncateTextString(raw: string): { textContent: string; truncated: boolean; sizeBytes: number } {
  const buf = Buffer.from(raw, "utf8");
  if (buf.length <= MAX_PREVIEW_TEXT_BYTES) {
    return { textContent: raw, truncated: false, sizeBytes: buf.length };
  }
  return {
    textContent: buf.subarray(0, MAX_PREVIEW_TEXT_BYTES).toString("utf8"),
    truncated: true,
    sizeBytes: buf.length,
  };
}

interface DocCardPreviewData {
  kind: string;
  sheetRows?: string[][];
  sheetCount?: number;
  heading?: string;
  lines?: string[];
  pageCount?: number;
  slideBg?: string;
  slideHeadline?: string;
  slideSublines?: string[];
  slideCount?: number;
  boardBoxes?: Array<{ x: number; y: number; w: number; h: number; fill: string; stroke: string; rx: number }>;
  itemCount?: number;
  codeLines?: string[];
  mediaThumbs?: string[];
  mediaCount?: number;
}

function safeParsePreviewJson(raw?: string | null): Record<string, unknown> | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) return null;
  try {
    const parsed = JSON.parse(trimmed);
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function readSheetCellText(val: unknown): string {
  if (val === null || val === undefined) return "";
  if (typeof val === "string" || typeof val === "number" || typeof val === "boolean") {
    return String(val).trim();
  }
  if (typeof val === "object") {
    const obj = val as Record<string, unknown>;
    const candidate = obj.display ?? obj.v ?? obj.value ?? obj.text ?? obj.raw ?? "";
    if (candidate !== null && candidate !== undefined && typeof candidate !== "object") {
      return String(candidate).trim();
    }
  }
  return "";
}

function extractSheetCardPreview(doc: DocItem): DocCardPreviewData {
  // 1. Structured doc.sheets array
  if (Array.isArray(doc.sheets) && doc.sheets.length > 0) {
    const firstTab = doc.sheets[0];
    const tabRows = Array.isArray(firstTab?.rows) ? firstTab.rows : [];
    const grid: string[][] = [];
    for (const row of tabRows.slice(0, 4)) {
      if (!Array.isArray(row)) continue;
      const cols = Array.from({ length: 4 }, (_, i) => readSheetCellText(row[i]).slice(0, 18));
      grid.push(cols);
    }
    if (grid.some((r) => r.some(Boolean))) {
      return { kind: "sheet", sheetRows: grid, sheetCount: doc.sheets.length };
    }
  }

  const raw = (doc.content ?? "").trim();
  if (!raw) {
    return { kind: "sheet", sheetRows: [], sheetCount: doc.sheets?.length || 1 };
  }

  // 2. JSON sheet content (cells map, rows, sheets[0].cells, data)
  const parsed = safeParsePreviewJson(raw);
  if (parsed) {
    const sheets = Array.isArray(parsed.sheets) ? parsed.sheets : null;
    const firstSheet = (sheets?.[0] && typeof sheets[0] === "object" ? sheets[0] : parsed) as Record<string, unknown>;
    const sheetCount = sheets && sheets.length > 0 ? sheets.length : doc.sheets?.length || 1;

    const cells =
      firstSheet.cells && typeof firstSheet.cells === "object" && !Array.isArray(firstSheet.cells)
        ? (firstSheet.cells as Record<string, unknown>)
        : null;
    if (cells) {
      const grid: string[][] = Array.from({ length: 4 }, () => ["", "", "", ""]);
      let found = 0;
      for (const [ref, val] of Object.entries(cells)) {
        const m = ref.match(/^([A-D])([1-4])$/i);
        if (!m) continue;
        const c = m[1]!.toUpperCase().charCodeAt(0) - 65;
        const r = Number(m[2]) - 1;
        const text = readSheetCellText(val);
        if (text) {
          grid[r]![c] = text.slice(0, 18);
          found += 1;
        }
      }
      if (found > 0) {
        return { kind: "sheet", sheetRows: grid, sheetCount };
      }
    }

    const rowsArr = Array.isArray(firstSheet.rows)
      ? firstSheet.rows
      : Array.isArray(parsed.rows)
        ? parsed.rows
        : Array.isArray(parsed.data)
          ? parsed.data
          : null;
    if (rowsArr && rowsArr.length > 0) {
      const grid = rowsArr.slice(0, 4).map((row) =>
        Array.isArray(row)
          ? Array.from({ length: 4 }, (_, i) => readSheetCellText(row[i]).slice(0, 18))
          : ["", "", "", ""],
      );
      if (grid.some((r) => r.some(Boolean))) {
        return { kind: "sheet", sheetRows: grid, sheetCount };
      }
    }

    return { kind: "sheet", sheetRows: [], sheetCount };
  }

  // 3. Markdown table or CSV/TSV fallback
  const rawLines = raw
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (rawLines.length > 0) {
    const isMdTable = rawLines.some((l) => l.includes("|"));
    const grid: string[][] = [];
    for (const line of rawLines) {
      if (grid.length >= 4) break;
      if (isMdTable) {
        if (/^\|?[\s:-]+\|[\s|:-]*$/.test(line)) continue;
        const parts = line
          .replace(/^\|/, "")
          .replace(/\|$/, "")
          .split("|")
          .map((c) => c.trim().slice(0, 18));
        if (parts.some(Boolean)) {
          grid.push(Array.from({ length: 4 }, (_, i) => parts[i] ?? ""));
        }
      } else {
        const sep = line.includes("\t") ? "\t" : ",";
        const parts = line
          .split(sep)
          .map((c) => c.trim().replace(/^["']|["']$/g, "").slice(0, 18));
        if (parts.some(Boolean)) {
          grid.push(Array.from({ length: 4 }, (_, i) => parts[i] ?? ""));
        }
      }
    }
    if (grid.some((r) => r.some(Boolean))) {
      return { kind: "sheet", sheetRows: grid, sheetCount: 1 };
    }
  }

  return { kind: "sheet", sheetRows: [], sheetCount: 1 };
}

function stripMarkupToLines(raw: string): string[] {
  return raw
    .replace(/<style[\s\S]*?<\/style>/gi, "\n")
    .replace(/<script[\s\S]*?<\/script>/gi, "\n")
    .replace(/<[^>]+>/g, "\n")
    .split(/\r?\n/)
    .map((l) => l.replace(/^[#>*\-\s]+/, "").replace(/[*`]/g, "").trim())
    .filter(Boolean);
}

function extractRichDocCardPreview(doc: DocItem): DocCardPreviewData {
  if (Array.isArray(doc.unifiedPages) && doc.unifiedPages.length > 0) {
    const first = doc.unifiedPages[0];
    const title = typeof first?.title === "string" ? first.title.trim() : "";
    const content = typeof first?.content === "string" ? first.content : "";
    const cleanLines = stripMarkupToLines(content);
    return {
      kind: doc.kind,
      heading: (title || cleanLines[0] || "").slice(0, 48),
      lines: (title ? cleanLines : cleanLines.slice(1)).slice(0, 4).map((l) => l.slice(0, 80)),
      pageCount: doc.unifiedPages.length,
    };
  }

  const raw = (doc.content ?? "").trim();
  if (!raw) {
    return { kind: doc.kind, heading: "", lines: [], pageCount: 1 };
  }

  const parsed = safeParsePreviewJson(raw);
  if (parsed && Array.isArray(parsed.pages) && parsed.pages.length > 0) {
    const first = parsed.pages[0] as Record<string, unknown>;
    const title = typeof first?.title === "string" ? first.title.trim() : "";
    const content = typeof first?.content === "string" ? first.content : "";
    const cleanLines = stripMarkupToLines(content);
    return {
      kind: doc.kind,
      heading: (title || cleanLines[0] || "").slice(0, 48),
      lines: (title ? cleanLines : cleanLines.slice(1)).slice(0, 4).map((l) => l.slice(0, 80)),
      pageCount: parsed.pages.length,
    };
  }

  const cleanLines = stripMarkupToLines(raw);
  return {
    kind: doc.kind,
    heading: (cleanLines[0] ?? "").slice(0, 48),
    lines: cleanLines.slice(1, 5).map((l) => l.slice(0, 80)),
    pageCount: 1,
  };
}

function extractSlideOrDesignCardPreview(doc: DocItem): DocCardPreviewData {
  if (doc.kind === "slide" && Array.isArray(doc.slides) && doc.slides.length > 0) {
    const first = doc.slides[0] as unknown as Record<string, unknown>;
    const bgRaw =
      (typeof first.background === "string" && first.background) ||
      (typeof first.bg === "string" && first.bg) ||
      "#FFFFFF";
    const slideBg =
      bgRaw.startsWith("#") || bgRaw.startsWith("rgb") || bgRaw.startsWith("linear-gradient")
        ? bgRaw
        : "#FFFFFF";
    const slideHeadline = typeof first.title === "string" ? first.title.trim().slice(0, 48) : "";
    const bullets = Array.isArray(first.bullets)
      ? first.bullets.map((b) => String(b ?? "").trim().slice(0, 60)).filter(Boolean).slice(0, 2)
      : [];
    return {
      kind: doc.kind,
      slideBg,
      slideHeadline,
      slideSublines: bullets,
      slideCount: doc.slides.length,
    };
  }

  const parsed = safeParsePreviewJson(doc.content);
  if (!parsed) {
    return { kind: doc.kind, slideBg: "#FFFFFF", slideHeadline: "", slideSublines: [], slideCount: 1 };
  }
  const slides = Array.isArray(parsed.slides) ? parsed.slides : null;
  const artboards = Array.isArray(parsed.artboards)
    ? parsed.artboards
    : Array.isArray(parsed.frames)
      ? parsed.frames
      : null;
  const pages = Array.isArray(parsed.pages) ? parsed.pages : null;
  const list = slides ?? artboards ?? pages;
  const first = (list?.[0] && typeof list[0] === "object" ? list[0] : parsed) as Record<string, unknown>;

  const bgRaw =
    (typeof first.background === "string" && first.background) ||
    (typeof first.bg === "string" && first.bg) ||
    (typeof first.fill === "string" && first.fill) ||
    "#FFFFFF";
  const slideBg =
    bgRaw.startsWith("#") || bgRaw.startsWith("rgb") || bgRaw.startsWith("linear-gradient")
      ? bgRaw
      : "#FFFFFF";

  const elements = (
    Array.isArray(first.elements)
      ? first.elements
      : Array.isArray(first.objects)
        ? first.objects
        : Array.isArray(first.nodes)
          ? first.nodes
          : Array.isArray(parsed.nodes)
            ? parsed.nodes
            : []
  ) as Array<Record<string, unknown>>;

  let slideHeadline = typeof first.title === "string" ? first.title.trim().slice(0, 48) : "";
  const slideSublines: string[] = [];
  for (const el of elements) {
    const txt = String(el.text ?? el.content ?? el.label ?? "")
      .replace(/<[^>]+>/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    if (!txt) continue;
    if (!slideHeadline) slideHeadline = txt.slice(0, 48);
    else if (slideSublines.length < 2) slideSublines.push(txt.slice(0, 60));
  }

  return {
    kind: doc.kind,
    slideBg,
    slideHeadline,
    slideSublines,
    slideCount: list ? list.length : 1,
  };
}

function extractBoardCardPreview(doc: DocItem): DocCardPreviewData {
  let nodes: Array<Record<string, unknown>> = [];
  if (Array.isArray(doc.boardNodes) && doc.boardNodes.length > 0) {
    nodes = doc.boardNodes as unknown as Array<Record<string, unknown>>;
  } else {
    const parsed = safeParsePreviewJson(doc.content);
    if (parsed) {
      nodes = (
        Array.isArray(parsed.shapes)
          ? parsed.shapes
          : Array.isArray(parsed.elements)
            ? parsed.elements
            : Array.isArray(parsed.nodes)
              ? parsed.nodes
              : Array.isArray(parsed.paths)
                ? parsed.paths
                : []
      ) as Array<Record<string, unknown>>;
    }
  }

  if (nodes.length === 0) {
    return { kind: "board", boardBoxes: [], itemCount: 0 };
  }

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const rawBoxes: Array<{ x: number; y: number; w: number; h: number; fill: string; stroke: string; rx: number }> = [];

  for (const n of nodes.slice(0, 24)) {
    const bounds = n.bounds && typeof n.bounds === "object" ? (n.bounds as Record<string, unknown>) : undefined;
    const x = Number(n.x ?? bounds?.x ?? 0);
    const y = Number(n.y ?? bounds?.y ?? 0);
    const w = Number(n.width ?? n.w ?? bounds?.width ?? 80);
    const h = Number(n.height ?? n.h ?? bounds?.height ?? 48);
    if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(w) && Number.isFinite(h)) {
      const clampedW = Math.max(12, w);
      const clampedH = Math.max(12, h);
      minX = Math.min(minX, x);
      minY = Math.min(minY, y);
      maxX = Math.max(maxX, x + clampedW);
      maxY = Math.max(maxY, y + clampedH);
      rawBoxes.push({
        x,
        y,
        w: clampedW,
        h: clampedH,
        fill: typeof n.fill === "string" && n.fill !== "none" ? n.fill : "#FFFFFF",
        stroke: typeof n.stroke === "string" ? n.stroke : "#18181B",
        rx: n.type === "ellipse" || n.kind === "ellipse" ? 999 : 6,
      });
    }
  }

  if (!Number.isFinite(minX) || maxX <= minX || maxY <= minY) {
    return { kind: "board", boardBoxes: [], itemCount: nodes.length };
  }

  const spanX = Math.max(1, maxX - minX);
  const spanY = Math.max(1, maxY - minY);
  const pad = 12;
  const vbW = 200;
  const vbH = 110;
  const scale = Math.min((vbW - pad * 2) / spanX, (vbH - pad * 2) / spanY);
  const offX = (vbW - spanX * scale) / 2 - minX * scale;
  const offY = (vbH - spanY * scale) / 2 - minY * scale;

  return {
    kind: "board",
    boardBoxes: rawBoxes.map((b) => ({
      ...b,
      x: Math.round((b.x * scale + offX) * 10) / 10,
      y: Math.round((b.y * scale + offY) * 10) / 10,
      w: Math.round(Math.max(8, b.w * scale) * 10) / 10,
      h: Math.round(Math.max(6, b.h * scale) * 10) / 10,
    })),
    itemCount: nodes.length,
  };
}

function extractCodeCardPreview(doc: DocItem): DocCardPreviewData {
  const raw = (doc.content ?? "").trim();
  if (!raw) return { kind: "code", codeLines: [] };
  const parsed = safeParsePreviewJson(raw);
  const codeText =
    parsed && typeof parsed.code === "string"
      ? parsed.code
      : parsed && typeof parsed.html === "string"
        ? parsed.html
        : raw;
  const codeLines = codeText
    .split(/\r?\n/)
    .slice(0, 6)
    .map((l) => l.slice(0, 120));
  return { kind: "code", codeLines };
}

function extractMediaCardPreview(doc: DocItem): DocCardPreviewData {
  const parsed = safeParsePreviewJson(doc.content);
  if (!parsed) return { kind: "media", mediaThumbs: [], mediaCount: 0 };
  const assets = (
    Array.isArray(parsed.assets)
      ? parsed.assets
      : Array.isArray(parsed.mediaAssets)
        ? parsed.mediaAssets
        : Array.isArray(parsed.clips)
          ? parsed.clips
          : []
  ) as Array<Record<string, unknown>>;
  const mediaThumbs: string[] = [];
  for (const a of assets) {
    const candidate =
      (typeof a.thumbnailUrl === "string" && a.thumbnailUrl) ||
      (typeof a.posterUrl === "string" && a.posterUrl) ||
      (typeof a.previewUrl === "string" && a.previewUrl) ||
      (typeof a.url === "string" && /\.(png|jpe?g|webp|gif|svg)(\?|$)/i.test(a.url) ? a.url : "") ||
      (typeof a.src === "string" && /\.(png|jpe?g|webp|gif|svg)(\?|$)/i.test(a.src) ? a.src : "");
    if (candidate && mediaThumbs.length < 3) {
      mediaThumbs.push(candidate);
    }
  }
  return { kind: "media", mediaThumbs, mediaCount: assets.length };
}

function extractDocCardPreview(doc: DocItem): DocCardPreviewData {
  switch (doc.kind) {
    case "sheet":
      return extractSheetCardPreview(doc);
    case "doc":
    case "pdf_template":
      return extractRichDocCardPreview(doc);
    case "slide":
    case "design":
      return extractSlideOrDesignCardPreview(doc);
    case "board":
      return extractBoardCardPreview(doc);
    case "code":
      return extractCodeCardPreview(doc);
    case "media":
      return extractMediaCardPreview(doc);
    default:
      return doc.content?.trim() ? extractRichDocCardPreview(doc) : { kind: doc.kind };
  }
}

function renderDocPreviewContent(doc: DocItem): { text: string; mimeType: string } {
  if (doc.kind === "sheet" && Array.isArray(doc.sheets) && doc.sheets.length > 0) {
    const lines: string[] = [];
    for (const tab of doc.sheets) {
      if (doc.sheets.length > 1) lines.push(`# ${tab.title}`);
      for (const row of tab.rows ?? []) {
        lines.push(row.map((c) => String(c?.raw ?? "")).join(","));
      }
    }
    return { text: lines.join("\n"), mimeType: "text/csv; charset=utf-8" };
  }
  if (doc.kind === "slide" && Array.isArray(doc.slides) && doc.slides.length > 0) {
    const text = doc.slides
      .map((s, i) => `## Slide ${i + 1}: ${s.title}\n${(s.bullets ?? []).map((b) => `- ${b}`).join("\n")}`)
      .join("\n\n");
    return { text, mimeType: "text/markdown; charset=utf-8" };
  }
  if (doc.kind === "board" && Array.isArray(doc.boardNodes) && doc.boardNodes.length > 0) {
    return {
      text: JSON.stringify({ title: doc.title, nodes: doc.boardNodes }, null, 2),
      mimeType: "application/json; charset=utf-8",
    };
  }
  return {
    text: doc.content ?? "",
    mimeType: doc.kind === "code" ? "text/plain; charset=utf-8" : "text/markdown; charset=utf-8",
  };
}

export function buildFilePreviewMeta(
  store: ThreePaceStore,
  input: { id?: string; artifactId?: string; attachmentId?: string; reqPath?: string },
): ExtRouteResult {
  const snap = store.getSnapshot();
  const allowedRoots = getAllowedPreviewRoots(store);
  const lookupId = (input.artifactId || input.id || "").trim();
  const attachmentLookupId = (input.attachmentId || input.id || "").trim();
  const reqPath = (input.reqPath || "").trim();

  // 1. Artifact lookup
  if (lookupId) {
    const artifact = snap.artifacts.find((a) => a.id === lookupId);
    if (artifact) {
      if (artifact.localFilePath && fs.existsSync(artifact.localFilePath)) {
        let realPath = path.resolve(artifact.localFilePath);
        try {
          realPath = fs.realpathSync(artifact.localFilePath);
        } catch {
          // keep resolved
        }
        if (!isPreviewPathAllowed(realPath, allowedRoots)) {
          return { handled: true, status: 403, payload: { ok: false, error: "Forbidden: artifact path outside allowed roots" } };
        }
        const stat = fs.statSync(realPath);
        if (stat.isFile()) {
          const mimeType = inferPreviewMime(realPath);
          const rawUrl = `/api/files/raw?path=${encodeURIComponent(realPath)}`;
          let textContent: string | undefined;
          let truncated: boolean | undefined;
          if (isTextPreviewable(realPath, mimeType)) {
            const read = readTruncatedTextFile(realPath);
            textContent = read.textContent;
            truncated = read.truncated;
          }
          return {
            handled: true,
            status: 200,
            payload: {
              ok: true,
              id: artifact.id,
              title: artifact.title,
              kind: artifact.kind,
              mimeType,
              filePath: realPath,
              sizeBytes: stat.size,
              ...(textContent !== undefined ? { textContent, truncated: Boolean(truncated) } : {}),
              rawUrl,
            },
          };
        }
      }

      if (artifact.docId) {
        const doc = snap.docs.find((d) => d.id === artifact.docId);
        if (doc) {
          const rendered = renderDocPreviewContent(doc);
          const trunc = truncateTextString(rendered.text);
          return {
            handled: true,
            status: 200,
            payload: {
              ok: true,
              id: artifact.id,
              title: artifact.title || doc.title,
              kind: artifact.kind,
              mimeType: rendered.mimeType,
              filePath: artifact.localFilePath ?? null,
              sizeBytes: trunc.sizeBytes,
              textContent: trunc.textContent,
              truncated: trunc.truncated,
              rawUrl: null,
            },
          };
        }
      }

      return {
        handled: true,
        status: 200,
        payload: {
          ok: true,
          id: artifact.id,
          title: artifact.title,
          kind: artifact.kind,
          mimeType: artifact.kind === "pdf" ? "application/pdf" : "text/plain; charset=utf-8",
          filePath: artifact.localFilePath ?? null,
          rawUrl: artifact.localFilePath ? `/api/files/raw?path=${encodeURIComponent(artifact.localFilePath)}` : null,
        },
      };
    }
  }

  // 2. Attachment lookup (by attachmentId or id)
  if (attachmentLookupId) {
    let foundAtt: { id: string; name: string; mimeType?: string; kind?: string; localPath?: string; url?: string; textPreview?: string } | null = null;
    for (const msgs of Object.values(snap.messagesByThread)) {
      for (const m of msgs) {
        const hit = (m.attachments ?? []).find((a) => a.id === attachmentLookupId);
        if (hit) {
          foundAtt = hit;
          break;
        }
      }
      if (foundAtt) break;
    }

    let diskPath: string | null = foundAtt?.localPath && fs.existsSync(foundAtt.localPath) ? foundAtt.localPath : null;
    if (!diskPath) {
      const safeId = attachmentLookupId.replace(/[^a-zA-Z0-9_-]/g, "");
      const attDir = path.resolve(store.dataDir, "attachments");
      if (safeId && fs.existsSync(attDir)) {
        const match = fs.readdirSync(attDir).find((f) => f.startsWith(`${safeId}-`));
        if (match) {
          const candidate = path.resolve(attDir, match);
          if (candidate.startsWith(attDir + path.sep) && fs.existsSync(candidate)) {
            diskPath = candidate;
          }
        }
      }
    }

    if (foundAtt || diskPath) {
      let realPath: string | null = null;
      let sizeBytes: number | undefined;
      if (diskPath) {
        try {
          realPath = fs.realpathSync(diskPath);
        } catch {
          realPath = path.resolve(diskPath);
        }
        if (!isPreviewPathAllowed(realPath, allowedRoots)) {
          return { handled: true, status: 403, payload: { ok: false, error: "Forbidden: attachment path outside allowed roots" } };
        }
        sizeBytes = fs.statSync(realPath).size;
      }

      const title = foundAtt?.name || (realPath ? path.basename(realPath).replace(/^att_[a-zA-Z0-9_-]+-/, "") : attachmentLookupId);
      const mimeType = inferPreviewMime(title, foundAtt?.mimeType);
      const rawUrl =
        foundAtt?.url || `/api/files/raw?attachmentId=${encodeURIComponent(attachmentLookupId)}`;

      let textContent: string | undefined;
      let truncated: boolean | undefined;
      if (realPath && isTextPreviewable(title, mimeType)) {
        const read = readTruncatedTextFile(realPath);
        textContent = read.textContent;
        truncated = read.truncated;
        sizeBytes = read.sizeBytes;
      } else if (foundAtt?.textPreview) {
        const trunc = truncateTextString(foundAtt.textPreview);
        textContent = trunc.textContent;
        truncated = trunc.truncated;
      }

      return {
        handled: true,
        status: 200,
        payload: {
          ok: true,
          id: attachmentLookupId,
          title,
          kind: foundAtt?.kind ?? (mimeType.startsWith("image/") ? "image" : "file"),
          mimeType,
          filePath: realPath,
          ...(sizeBytes !== undefined ? { sizeBytes } : {}),
          ...(textContent !== undefined ? { textContent, truncated: Boolean(truncated) } : {}),
          rawUrl,
        },
      };
    }
  }

  // 3. Doc lookup fallback by id
  if (lookupId) {
    const doc = snap.docs.find((d) => d.id === lookupId);
    if (doc) {
      const rendered = renderDocPreviewContent(doc);
      const trunc = truncateTextString(rendered.text);
      return {
        handled: true,
        status: 200,
        payload: {
          ok: true,
          id: doc.id,
          title: doc.title,
          kind: doc.kind,
          mimeType: rendered.mimeType,
          filePath: null,
          sizeBytes: trunc.sizeBytes,
          textContent: trunc.textContent,
          truncated: trunc.truncated,
          rawUrl: null,
        },
      };
    }
  }

  // 4. Direct path preview (only within allowed roots)
  if (reqPath) {
    const resolved = path.isAbsolute(reqPath) ? path.resolve(reqPath) : path.resolve(store.dataDir, reqPath);
    if (!fs.existsSync(resolved)) {
      if (!isPreviewPathAllowed(resolved, allowedRoots)) {
        return { handled: true, status: 403, payload: { ok: false, error: "Forbidden: path outside allowed roots" } };
      }
      return { handled: true, status: 404, payload: { ok: false, error: "File not found" } };
    }
    let realPath = resolved;
    try {
      realPath = fs.realpathSync(resolved);
    } catch {
      // keep resolved
    }
    if (!isPreviewPathAllowed(realPath, allowedRoots)) {
      return { handled: true, status: 403, payload: { ok: false, error: "Forbidden: path outside allowed roots" } };
    }
    const stat = fs.statSync(realPath);
    if (!stat.isFile()) {
      return { handled: true, status: 400, payload: { ok: false, error: "Target is not a regular file" } };
    }
    const title = path.basename(realPath);
    const mimeType = inferPreviewMime(title);
    let textContent: string | undefined;
    let truncated: boolean | undefined;
    if (isTextPreviewable(title, mimeType)) {
      const read = readTruncatedTextFile(realPath);
      textContent = read.textContent;
      truncated = read.truncated;
    }
    return {
      handled: true,
      status: 200,
      payload: {
        ok: true,
        id: title,
        title,
        kind: mimeType.startsWith("image/") ? "image" : mimeType === "application/pdf" ? "pdf" : "file",
        mimeType,
        filePath: realPath,
        sizeBytes: stat.size,
        ...(textContent !== undefined ? { textContent, truncated: Boolean(truncated) } : {}),
        rawUrl: `/api/files/raw?path=${encodeURIComponent(realPath)}`,
      },
    };
  }

  return {
    handled: true,
    status: 404,
    payload: { ok: false, error: `Artifact or file not found: ${lookupId || attachmentLookupId || "(empty)"}` },
  };
}

const startupFilesMirrorScheduled = new WeakSet<ThreePaceStore>();

function ensureStartupFilesMirrorScheduled(store: ThreePaceStore): void {
  if (startupFilesMirrorScheduled.has(store)) return;
  startupFilesMirrorScheduled.add(store);
  scheduleFilesMirrorSync(store, 1500);
}

export interface ExtRouteRequestContext {
  req?: IncomingMessage;
  url?: URL;
  remoteAccess?: RemoteAccessConfig;
  actor?: VaultActor;
}

function requireTrustedLocalOwner(
  store: ThreePaceStore,
  pathname: string,
  reqCtx?: ExtRouteRequestContext,
): { ok: true } | { ok: false; status: number; payload: Record<string, unknown> } {
  let actor: VaultActor | null = null;
  if (reqCtx?.req) {
    const reqUrl = reqCtx.url ?? new URL(reqCtx.req.url || pathname, "http://127.0.0.1");
    const remoteAccess: RemoteAccessConfig = reqCtx.remoteAccess ?? {
      tunnelEnabled: false,
      customDomain: "",
      pairToken: "",
      requireLanAuth: false,
      remoteControlEnabled: false,
      pairedDevices: [],
    };
    actor = resolveRequestActor(store.getSnapshotReadOnly(), reqCtx.req, reqUrl, remoteAccess);
  } else if (reqCtx?.actor) {
    actor = reqCtx.actor;
  }
  if (actor && (actor.untrusted || !actor.isLocal || Boolean(actor.botId))) {
    return {
      ok: false,
      status: actor.untrusted ? 401 : 403,
      payload: {
        ok: false,
        code: actor.untrusted ? "PAIRING_REQUIRED" : "OWNER_AUTH_REQUIRED",
        error: "仅允许本机受信任的所有者访问凭据与登录提交接口",
      },
    };
  }
  return { ok: true };
}

function resolveBrowserGateBotId(
  store: ThreePaceStore,
  body: Record<string, unknown>,
  botNameArg: string,
): string {
  const explicitBotId = typeof body.botId === "string" && body.botId.trim() ? body.botId.trim() : "";
  if (explicitBotId) return explicitBotId;
  const snap = store.getSnapshotReadOnly();
  if (botNameArg) {
    const byName = snap.bots.find((b) => b.name === botNameArg);
    if (byName) return byName.id;
  }
  return snap.me.assistantBotId || snap.bots[0]?.id || "bot_assistant";
}

export async function handleExtendedGetRoute(
  store: ThreePaceStore,
  p2p: IrohP2pEngine | undefined,
  pathname: string,
  searchParams?: URLSearchParams,
  reqCtx?: ExtRouteRequestContext,
): Promise<ExtRouteResult> {
  ensureStartupFilesMirrorScheduled(store);
  const [cleanPath, inlineQuery] = pathname.split("?", 2);
  const query = searchParams ?? (inlineQuery ? new URLSearchParams(inlineQuery) : undefined);

  if (cleanPath === "/api/engines/status") {
    const forceRefresh = query?.get("force") === "1" || query?.get("force") === "true";
    await refreshLiveEngineQuotas(store.dataDir, forceRefresh ? { force: true } : undefined);
    return { handled: true, status: 200, payload: { ok: true, engines: getEngineStatuses(store.dataDir, store) } };
  }
  if (cleanPath && (cleanPath.startsWith("/_mail-lab/") || cleanPath.startsWith("/api/mail-hub/"))) {
    const snap = store.getSnapshot();
    const assistantBot =
      (snap.me.assistantBotId ? snap.bots.find((b) => b.id === snap.me.assistantBotId) : null) ??
      snap.bots.find((b) => !b.isRemoteFriendBot) ??
      snap.bots[0] ??
      null;
    return handleMailHubApi(store.dataDir, "GET", cleanPath, {}, {
      botId: assistantBot?.id ?? snap.me.assistantBotId,
      botName: assistantBot?.name,
      userName: snap.me.name,
    });
  }
  if (cleanPath === "/api/direct-apps") {
    const composioCfg = loadComposioConfig(store);
    const gmailAccounts = (composioCfg.accountSlots ?? [])
      .filter(
        (slot) =>
          slot.status === "connected" &&
          String(slot.appSlug ?? "").trim().toLowerCase() === "gmail",
      )
      .map((slot) => ({
        id: slot.id,
        email: slot.label?.trim() || "Gmail",
        provider: "gmail_oauth",
        label: slot.label?.trim() || "Gmail",
      }));
    const apps = await listDirectApps(store.dataDir, { gmailAccounts });
    return { handled: true, status: 200, payload: { ok: true, apps } };
  }
  if (cleanPath === "/_arena-solve/challenges" || cleanPath === "/api/arena-solve/challenges") {
    const res = listArenaSolveChallenges();
    return { handled: true, status: res.ok ? 200 : 500, payload: res };
  }
  if (cleanPath === "/api/engines/accounts/risk-check") {
    const accountId = query?.get("accountId")?.trim() || null;
    const engine = (query?.get("engine")?.trim() || null) as AiEngineId | null;
    const force = query?.get("force") === "1" || query?.get("force") === "true";
    if (!force && !accountId && !engine) {
      const cached = getCachedAccountsRiskCheck(store.dataDir);
      if (cached) {
        return { handled: true, status: 200, payload: cached };
      }
    }
    const payload = await runAccountsRiskCheck(store, { accountId, engine });
    return { handled: true, status: 200, payload };
  }
  if (cleanPath === "/api/p2p/status") {
    const status = p2p?.getStatus() ?? {
      online: false,
      nodeId: store.getSnapshot().me.irohNodeId,
      relayUrl: null,
      directAddrs: [],
      peerCount: 0,
    };
    return { handled: true, status: 200, payload: { ok: true, ...status } };
  }

  if (cleanPath === "/api/internal/collab/bots") {
    const snap = store.getSnapshot();
    const bots = snap.bots.map((b) => ({
      id: b.id,
      name: b.name,
      role: b.title,
      engine: b.engine,
      model: b.model,
      busy: Boolean(b.busy),
      turnPhase: b.turnPhase ?? "idle",
      dmThreadId: b.dmThreadId,
    }));
    return { handled: true, status: 200, payload: { ok: true, bots } };
  }

  if (cleanPath === "/api/internal/collab/rooms") {
    const snap = store.getSnapshot();
    const rooms = snap.groups.map((g) => ({
      id: g.id,
      name: g.name,
      threadId: g.threadId,
      memberBotIds: [...g.memberBotIds],
      memberNames: g.memberBotIds
        .map((id) => snap.bots.find((b) => b.id === id)?.name)
        .filter((name): name is string => Boolean(name)),
    }));
    return { handled: true, status: 200, payload: { ok: true, rooms } };
  }

  if (cleanPath === "/api/internal/collab/assignments" || cleanPath?.startsWith("/api/internal/collab/assignments/")) {
    const pathId = cleanPath.startsWith("/api/internal/collab/assignments/")
      ? decodeURIComponent(cleanPath.slice("/api/internal/collab/assignments/".length))
      : undefined;
    const id = pathId || query?.get("id")?.trim() || undefined;
    const parentThreadId = query?.get("parentThreadId")?.trim() || undefined;
    const targetThreadId = query?.get("targetThreadId")?.trim() || undefined;
    const assignments = listAssignments(store.dataDir, {
      ...(id ? { id } : {}),
      ...(parentThreadId ? { parentThreadId } : {}),
      ...(targetThreadId ? { targetThreadId } : {}),
    });
    return { handled: true, status: 200, payload: { ok: true, assignments } };
  }

  if (cleanPath === "/api/internal/im/messages") {
    const rawPluginId = query?.get("pluginId")?.trim() || "";
    const q = query?.get("query") ?? query?.get("q") ?? "";
    const limitRaw = query?.get("limit");
    const limit = limitRaw !== null && limitRaw !== undefined ? Number(limitRaw) : undefined;
    if (rawPluginId) {
      if (!isImPluginId(rawPluginId)) {
        return { handled: true, status: 404, payload: { ok: false, error: `IM plugin not found: ${rawPluginId}` } };
      }
      const res = await queryImPluginMessages(store.dataDir, rawPluginId, {
        query: q,
        limit: Number.isFinite(limit) ? limit : undefined,
      });
      return { handled: true, status: 200, payload: res };
    }
    const connected = listImPlugins(store.dataDir).filter((p) => p.connected && p.enabled);
    if (connected.length === 0) {
      return {
        handled: true,
        status: 200,
        payload: {
          ok: false,
          messages: [],
          count: 0,
          connectedPlugins: [],
          hint: "当前尚未连接任何外部 IM 插件（Telegram / 飞书 / Lark / iMessage）。请前往「设置 → IM 插件」完成连接。",
        },
      };
    }
    const first = connected[0]!;
    const res = await queryImPluginMessages(store.dataDir, first.id, {
      query: q,
      limit: Number.isFinite(limit) ? limit : undefined,
    });
    return {
      handled: true,
      status: 200,
      payload: {
        ...res,
        connectedPlugins: connected.map((p) => ({ id: p.id, name: p.name, accountLabel: p.accountLabel })),
      },
    };
  }

  if (cleanPath === "/api/model-lab/runs") {
    const runs = listModelLabRuns(store.dataDir);
    return { handled: true, status: 200, payload: { ok: true, runs } };
  }

  if (cleanPath === "/api/model-lab/leaderboard") {
    const leaderboard = computeModelLabLeaderboard(store);
    return { handled: true, status: 200, payload: leaderboard };
  }

  if (cleanPath === "/api/model-lab/tier-routing") {
    const config = loadModelTierRouting(store);
    return { handled: true, status: 200, payload: { ok: true, config } };
  }

  if (cleanPath === "/api/doc-categories") {
    const categories = store.getSnapshot().docCategories ?? [];
    return { handled: true, status: 200, payload: { ok: true, categories } };
  }

  if (cleanPath === "/api/inbox") {
    const rawInbox = store.getSnapshot().inbox ?? [];
    const normalized = rawInbox.map((item) => normalizeInboxItemBucket(item));
    const bucketParam = query?.get("bucket")?.trim().toLowerCase();
    const categoryParam = query?.get("category")?.trim().toLowerCase();
    let items =
      bucketParam === "reminders" || bucketParam === "mailbox"
        ? normalized.filter((item) => item.bucket === bucketParam)
        : normalized;
    if (
      categoryParam === "program_push" ||
      categoryParam === "invite" ||
      categoryParam === "approval" ||
      categoryParam === "email" ||
      categoryParam === "proactive_push"
    ) {
      items = items.filter((item) => item.category === categoryParam);
    }
    const reminders = normalized.filter((item) => item.bucket === "reminders");
    const mailbox = normalized.filter((item) => item.bucket === "mailbox");
    return {
      handled: true,
      status: 200,
      payload: {
        ok: true,
        items,
        reminders,
        mailbox,
        unreadReminders: reminders.filter((item) => !item.read).length,
        unreadMailbox: mailbox.filter((item) => !item.read).length,
      },
    };
  }

  const inboxThreadMatch = (cleanPath ?? "").match(/^\/api\/inbox\/([^/]+)\/thread$/);
  if (inboxThreadMatch?.[1]) {
    const itemId = decodeURIComponent(inboxThreadMatch[1]);
    const snap = store.getSnapshot();
    const existing = (snap.inbox ?? []).find((item) => item.id === itemId);
    if (!existing) {
      return {
        handled: true,
        status: 404,
        payload: { ok: false, error: `未找到对应的收件箱条目：${itemId}` },
      };
    }

    const normalized = normalizeInboxItemBucket(existing);
    const meta = (existing.metadata && typeof existing.metadata === "object" ? existing.metadata : {}) as Record<
      string,
      unknown
    >;
    const emailThreadId = normalized.emailThreadId || (typeof meta.emailThreadId === "string" && meta.emailThreadId.trim() ? meta.emailThreadId.trim() : undefined);
    const emailMessageId =
      normalized.emailMessageId ||
      (typeof meta.emailMessageId === "string" && meta.emailMessageId.trim() ? meta.emailMessageId.trim() : undefined);
    const rawSubject = (normalized.emailSubject || existing.title || "").trim();
    const stripSubjectPrefix = (s: string): string =>
      s
        .replace(/^(?:\s*(?:re|fwd|fw|回复|转发)\s*[:：]\s*)+/i, "")
        .replace(/\s+/g, " ")
        .trim();
    const baseSubject = stripSubjectPrefix(rawSubject);
    const normBaseSubject = baseSubject.toLowerCase();

    const fallbackCreatedAt =
      typeof existing.createdAt === "number" && Number.isFinite(existing.createdAt) ? existing.createdAt : Date.now();
    const fallbackMessage: InboxEmailThreadMessage = {
      id: emailMessageId || existing.id,
      ...(emailThreadId ? { threadId: emailThreadId } : {}),
      from: existing.fromName || (typeof meta.senderEmail === "string" && meta.senderEmail.trim() ? meta.senderEmail.trim() : "Email"),
      ...(normalized.emailTo ? { to: normalized.emailTo } : {}),
      subject: rawSubject || undefined,
      date: new Date(fallbackCreatedAt).toISOString(),
      timestampMs: fallbackCreatedAt,
      body:
        (typeof meta.fullBody === "string" && meta.fullBody.trim()) ||
        existing.body ||
        existing.summary ||
        existing.title ||
        "",
      isSent: false,
    };

    const isEmailItem =
      normalized.bucket === "mailbox" ||
      normalized.category === "email" ||
      Boolean(emailThreadId) ||
      String(existing.sourceChannel ?? "").toLowerCase() === "gmail" ||
      String(existing.sourceChannel ?? "").toLowerCase() === "outlook";

    const byId = new Map<string, InboxEmailThreadMessage>();
    let fetchedRemoteCount = 0;

    if (isEmailItem) {
      const parseTs = (raw: unknown): number | undefined => {
        if (typeof raw === "number" && Number.isFinite(raw)) {
          return raw > 1e12 ? raw : raw * 1000;
        }
        if (typeof raw === "string" && raw.trim()) {
          const s = raw.trim();
          if (/^\d{10,13}$/.test(s)) {
            const n = Number(s);
            return n > 1e12 ? n : n * 1000;
          }
          const parsed = Date.parse(s);
          if (!Number.isNaN(parsed)) return parsed;
        }
        return undefined;
      };

      const extractHeaderVal = (headers: unknown, name: string): string => {
        if (!Array.isArray(headers)) return "";
        const lower = name.toLowerCase();
        for (const h of headers) {
          if (!h || typeof h !== "object") continue;
          const rec = h as Record<string, unknown>;
          if (typeof rec.name === "string" && rec.name.toLowerCase() === lower && typeof rec.value === "string") {
            return rec.value.trim();
          }
        }
        return "";
      };

      const unwrapThreadMsgs = (payload: unknown): Array<Record<string, unknown>> => {
        if (!payload) return [];
        if (Array.isArray(payload)) {
          return payload.filter((x): x is Record<string, unknown> => Boolean(x && typeof x === "object"));
        }
        if (typeof payload === "string") {
          const trimmed = payload.trim();
          if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
            try {
              return unwrapThreadMsgs(JSON.parse(trimmed));
            } catch {
              return [];
            }
          }
          return [];
        }
        if (typeof payload !== "object") return [];
        const obj = payload as Record<string, unknown>;
        if (Array.isArray(obj.messages)) return unwrapThreadMsgs(obj.messages);
        if (Array.isArray(obj.emails)) return unwrapThreadMsgs(obj.emails);
        if (Array.isArray(obj.items)) return unwrapThreadMsgs(obj.items);
        if (Array.isArray(obj.value)) return unwrapThreadMsgs(obj.value);
        if (obj.data !== undefined) {
          const nested = unwrapThreadMsgs(obj.data);
          if (nested.length > 0) return nested;
        }
        if (obj.result !== undefined) {
          const nested = unwrapThreadMsgs(obj.result);
          if (nested.length > 0) return nested;
        }
        if (Array.isArray(obj.content)) {
          for (const part of obj.content) {
            if (part && typeof part === "object" && typeof (part as Record<string, unknown>).text === "string") {
              const nested = unwrapThreadMsgs((part as Record<string, unknown>).text);
              if (nested.length > 0) return nested;
            }
          }
        }
        return [];
      };

      try {
        const status = await Promise.race([
          getComposioStatus(store),
          new Promise<null>((resolve) => {
            const t = setTimeout(() => resolve(null), CARD_GMAIL_TIMEOUT_MS);
            t.unref?.();
          }),
        ]);
        const gmailApp = status?.configured ? status.apps.find((a) => a.slug === "gmail" && a.connected) : undefined;
        if (gmailApp) {
          const connectedAccounts = gmailApp.accounts.filter((a) => a.status === "connected");
          const accountsToQuery =
            connectedAccounts.length > 0
              ? connectedAccounts
              : gmailApp.accounts[0]
                ? [gmailApp.accounts[0]]
                : [undefined];

          const rfc822Id =
            (typeof meta.rfc822MessageId === "string" && meta.rfc822MessageId.trim()) ||
            (emailMessageId && emailMessageId.includes("@") ? emailMessageId : "");
          const safeSubject = baseSubject.replace(/"/g, '\\"');
          const queryParts: string[] = [];
          if (rfc822Id) queryParts.push(`rfc822msgid:${rfc822Id}`);
          if (safeSubject) queryParts.push(`subject:"${safeSubject}"`);
          const baseQuery =
            queryParts.length > 0
              ? `(${queryParts.join(" OR ")}) -in:trash -in:spam`
              : "-in:trash -in:spam newer_than:30d";

          const queryVariants = [baseQuery, `in:sent ${baseQuery}`];
          const fetches: Array<Promise<{ ok: boolean; data?: unknown }>> = [];
          for (const acc of accountsToQuery) {
            const targetAccountId = acc?.connectedAccountId || acc?.id || undefined;
            for (const q of queryVariants) {
              fetches.push(
                executeComposioAppTool(
                  store,
                  "gmail",
                  "GMAIL_FETCH_EMAILS",
                  { query: q, max_results: 25, include_payload: true },
                  targetAccountId,
                ).catch(() => ({ ok: false })),
              );
            }
          }

          const results = await Promise.all(fetches);
          for (const res of results) {
            if (!res.ok) continue;
            const rawList = unwrapThreadMsgs(res.data);
            for (const m of rawList) {
              const labelIds = Array.isArray(m.labelIds)
                ? m.labelIds.map((l) => String(l).toUpperCase())
                : [];
              if (labelIds.includes("TRASH") || labelIds.includes("SPAM")) continue;

              const payloadObj =
                m.payload && typeof m.payload === "object" ? (m.payload as Record<string, unknown>) : null;
              const headers = payloadObj?.headers ?? m.headers;
              const previewObj =
                m.preview && typeof m.preview === "object" ? (m.preview as Record<string, unknown>) : null;

              const msgThreadId = String(m.threadId ?? m.conversationId ?? "").trim() || undefined;
              const msgSubject = String(m.subject ?? m.title ?? extractHeaderVal(headers, "subject") ?? "").trim();
              const msgNormSubject = stripSubjectPrefix(msgSubject).toLowerCase();

              const threadMatched = emailThreadId
                ? Boolean(msgThreadId && msgThreadId === emailThreadId) ||
                  (!msgThreadId && normBaseSubject.length >= 3 && msgNormSubject === normBaseSubject)
                : normBaseSubject.length >= 3 && msgNormSubject === normBaseSubject;
              if (!threadMatched) continue;

              const msgId =
                String(m.messageId ?? m.id ?? "").trim() ||
                `${msgThreadId ?? ""}_${msgSubject}_${String(m.messageTimestamp ?? m.internalDate ?? m.date ?? "")}`;
              if (!msgId) continue;

              const fromVal = String(
                m.sender ?? (typeof m.from === "string" ? m.from : "") ?? extractHeaderVal(headers, "from") ?? "",
              ).trim() || "Email";
              const toVal = String(m.to ?? extractHeaderVal(headers, "to") ?? "").trim() || undefined;
              const rawDate =
                m.messageTimestamp ?? m.internalDate ?? m.date ?? m.receivedDateTime ?? extractHeaderVal(headers, "date") ?? "";
              const ts = parseTs(rawDate);
              const dateStr = ts ? new Date(ts).toISOString() : String(rawDate || new Date().toISOString());
              const snippetVal = String(previewObj?.body ?? m.snippet ?? m.bodyPreview ?? "").trim();
              const extractMimeHtml = (node: unknown): string => {
                if (!node || typeof node !== "object") return "";
                const rec = node as Record<string, unknown>;
                const mime = String(rec.mimeType ?? "").toLowerCase();
                const bodyObj = rec.body && typeof rec.body === "object" ? (rec.body as Record<string, unknown>) : null;
                if (mime === "text/html" && typeof bodyObj?.data === "string" && bodyObj.data.trim()) {
                  try {
                    return Buffer.from(bodyObj.data.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8");
                  } catch {
                    return "";
                  }
                }
                if (Array.isArray(rec.parts)) {
                  for (const part of rec.parts) {
                    const found = extractMimeHtml(part);
                    if (found) return found;
                  }
                }
                return "";
              };
              const mimeHtml = extractMimeHtml(payloadObj);
              const bodyRaw = mimeHtml || m.messageText || m.body || m.text || snippetVal || "";
              const bodyStr =
                typeof bodyRaw === "object" && bodyRaw !== null
                  ? String((bodyRaw as Record<string, unknown>).content ?? JSON.stringify(bodyRaw))
                  : String(bodyRaw);

              const entry: InboxEmailThreadMessage = {
                id: msgId,
                ...(msgThreadId ? { threadId: msgThreadId } : {}),
                from: fromVal,
                ...(toVal ? { to: toVal } : {}),
                ...(msgSubject ? { subject: msgSubject } : {}),
                date: dateStr,
                ...(ts !== undefined ? { timestampMs: ts } : {}),
                body: bodyStr.slice(0, 200_000),
                isSent: labelIds.includes("SENT"),
              };

              const prev = byId.get(msgId);
              if (!prev || entry.body.length > prev.body.length) {
                byId.set(msgId, entry);
              }
              fetchedRemoteCount += 1;
            }
          }
        }
      } catch {
        // Offline or Composio error: gracefully fall back to local sent records + inbox item
      }

      // Merge locally recorded sent replies so the user's own replies always appear
      const sentRecords = loadSentMailSync(store.dataDir);
      for (const rec of sentRecords) {
        const recNormSubject = stripSubjectPrefix(rec.subject || "").toLowerCase();
        const matches =
          (Boolean(emailThreadId) && Boolean(rec.threadId) && rec.threadId === emailThreadId) ||
          (normBaseSubject.length >= 3 && recNormSubject === normBaseSubject);
        if (!matches) continue;
        if (byId.has(rec.id)) continue;
        const sentAt = typeof rec.sentAt === "number" && Number.isFinite(rec.sentAt) ? rec.sentAt : Date.now();
        byId.set(rec.id, {
          id: rec.id,
          ...(rec.threadId ? { threadId: rec.threadId } : emailThreadId ? { threadId: emailThreadId } : {}),
          from: rec.accountId || snap.me.name || "我",
          ...(rec.to ? { to: rec.to } : {}),
          ...(rec.subject ? { subject: rec.subject } : {}),
          date: new Date(sentAt).toISOString(),
          timestampMs: sentAt,
          body: rec.snippet || "",
          isSent: true,
        });
      }
    }

    // Ensure the inbox item itself is present when remote fetch returned nothing (e.g. offline)
    if (fetchedRemoteCount === 0 && !byId.has(fallbackMessage.id)) {
      byId.set(fallbackMessage.id, fallbackMessage);
    }

    const messages = Array.from(byId.values()).sort((a, b) => {
      const ta = a.timestampMs ?? (Date.parse(a.date) || 0);
      const tb = b.timestampMs ?? (Date.parse(b.date) || 0);
      return ta - tb;
    });

    return {
      handled: true,
      status: 200,
      payload: {
        ok: true,
        threadId: emailThreadId ?? null,
        messages,
      },
    };
  }

  if (cleanPath === "/api/assistant/heartbeat") {
    const config = loadAssistantHeartbeatConfig(store.dataDir);
    return { handled: true, status: 200, payload: { ok: true, config } };
  }

  if (cleanPath === "/api/arena/prompt-bank") {
    const items = listArenaPromptBank(store.dataDir);
    return { handled: true, status: 200, payload: { ok: true, items } };
  }

  const threadTermActMatch = cleanPath?.match(/^\/api\/threads\/([^/]+)\/terminal-activity$/);
  if (threadTermActMatch?.[1]) {
    const threadId = decodeURIComponent(threadTermActMatch[1]);
    const activities = getThreadTerminalActivities(threadId);
    return { handled: true, status: 200, payload: { ok: true, threadId, activities } };
  }

  if (cleanPath === "/api/arena/sessions") {
    const sessions = listArenaV2Sessions(store.dataDir);
    return { handled: true, status: 200, payload: { ok: true, sessions } };
  }

  const arenaSessionMatch = cleanPath?.match(/^\/api\/arena\/sessions\/([^/]+)$/);
  if (arenaSessionMatch?.[1]) {
    const id = decodeURIComponent(arenaSessionMatch[1]);
    const session = getArenaV2Session(store.dataDir, id);
    if (!session) {
      return { handled: true, status: 404, payload: { ok: false, error: `Arena session not found: ${id}` } };
    }
    return { handled: true, status: 200, payload: { ok: true, session } };
  }

  if (cleanPath === "/api/media/capabilities") {
    const force = query?.get("force") === "1" || query?.get("force") === "true";
    const directorCaps = detectMediaCapabilities({ force });
    const mediaMod = await loadMediaGenModuleSafe();
    let legacyCaps: Record<string, unknown> = {};
    if (mediaMod?.listAvailableMediaCapabilities) {
      try {
        const rawCaps = await Promise.resolve(mediaMod.listAvailableMediaCapabilities(store.dataDir));
        if (rawCaps && typeof rawCaps === "object" && !Array.isArray(rawCaps)) {
          legacyCaps = rawCaps as Record<string, unknown>;
        }
      } catch {
        // Keep media director capabilities available even if optional provider probe fails
      }
    }
    return {
      handled: true,
      status: 200,
      payload: {
        ...legacyCaps,
        ...directorCaps,
        ok: true,
        director: directorCaps,
        capabilities: {
          ...((legacyCaps.capabilities && typeof legacyCaps.capabilities === "object"
            ? (legacyCaps.capabilities as Record<string, unknown>)
            : legacyCaps) ?? {}),
          ...directorCaps,
        },
      },
    };
  }

  const artifactContentMatch = cleanPath?.match(/^\/api\/artifacts\/([^/]+)\/content$/);
  if (artifactContentMatch?.[1]) {
    const targetId = decodeURIComponent(artifactContentMatch[1]);
    return buildFilePreviewMeta(store, { id: targetId });
  }

  // v0.3.0 Runtime Active Jobs
  if (cleanPath === "/api/runtime/active-jobs") {
    return { handled: true, status: 200, payload: getActiveRuntimeJobs(store) };
  }

  // v0.3.0 Paginated Interview Session GET
  const interviewGetMatch = cleanPath?.match(/^\/api\/interview\/([^/]+)$/);
  if (interviewGetMatch?.[1]) {
    const id = decodeURIComponent(interviewGetMatch[1]);
    const res = getInterviewSession(store, id);
    return { handled: true, status: res.status ?? (res.ok ? 200 : 404), payload: res };
  }

  // v0.3.0 Git Worktree Guard GET routes
  if (cleanPath === "/api/worktrees") {
    return { handled: true, status: 200, payload: listWorktrees(store.dataDir) };
  }
  const worktreeDiffMatch = cleanPath?.match(/^\/api\/worktrees\/([^/]+)\/diff$/);
  if (worktreeDiffMatch?.[1]) {
    const id = decodeURIComponent(worktreeDiffMatch[1]);
    const res = await getWorktreeDiff(store.dataDir, id);
    return { handled: true, status: res.statusCode ?? (res.ok ? 200 : 404), payload: res };
  }

  // v0.3.0 Zero-AI Script Routines & Event Triggers GET routes
  if (cleanPath === "/api/script-routines") {
    const miniAppId = query?.get("miniAppId") || undefined;
    return {
      handled: true,
      status: 200,
      payload: { ok: true, scriptRoutines: listScriptRoutines(store, { miniAppId }) },
    };
  }
  if (cleanPath === "/api/event-triggers") {
    return { handled: true, status: 200, payload: { ok: true, eventTriggers: listEventTriggers(store) } };
  }

  // v0.3.0 Optional Self-Hosted Cloud Sync GET routes
  if (cleanPath === "/api/cloud-sync/config") {
    return { handled: true, status: 200, payload: { ok: true, config: getPublicCloudSyncConfig(store) } };
  }

  // v0.3.1 Stateful PTY Interactive Terminal GET routes
  if (cleanPath === "/api/ide/terminal/sessions") {
    return { handled: true, status: 200, payload: listTerminalSessions() };
  }
  const ptyOutputMatch = cleanPath?.match(/^\/api\/ide\/terminal\/sessions\/([^/]+)\/output$/);
  if (ptyOutputMatch?.[1]) {
    const id = decodeURIComponent(ptyOutputMatch[1]);
    const sinceSeq = Number(searchParams?.get("sinceSeq") ?? "0") || 0;
    const res = readTerminalOutput(id, sinceSeq);
    return { handled: true, status: res.status ?? (res.ok ? 200 : 404), payload: res };
  }

  // v0.3.3 / v0.4.1 Room-Scoped Multi-Profile Live Browser GET routes (+ Electron bridge proxy)
  if (cleanPath === "/api/browser/status") {
    const roomId = (searchParams ?? query)?.get("roomId") || undefined;
    const status = await getLiveBrowserStatus(store.dataDir, { ...(roomId ? { roomId } : {}) });
    return { handled: true, status: 200, payload: status };
  }
  if (cleanPath === "/api/browser/screenshot") {
    const qs = searchParams ?? query;
    const rawFormat = qs?.get("format");
    const rawQuality = qs?.get("quality");
    const roomId = qs?.get("roomId") || undefined;
    const revealScreen = qs?.get("revealScreen") === "true" || qs?.get("revealScreen") === "1";
    const format = rawFormat === "png" ? "png" : "jpeg";
    const quality = rawQuality ? Number(rawQuality) : undefined;
    const res = await captureLiveBrowserScreenshot({
      format,
      ...(typeof quality === "number" && Number.isFinite(quality) ? { quality } : {}),
      ...(roomId ? { roomId } : {}),
      ...(revealScreen ? { revealScreen: true } : {}),
    });
    return { handled: true, status: res.ok ? 200 : 400, payload: res };
  }
  if (cleanPath === "/api/site-credentials") {
    const auth = requireTrustedLocalOwner(store, cleanPath, reqCtx);
    if (!auth.ok) {
      return { handled: true, status: auth.status, payload: auth.payload };
    }
    const credentials = listSiteCredentials(store.dataDir);
    return { handled: true, status: 200, payload: { ok: true, credentials } };
  }
  if (cleanPath === "/api/browser/profiles") {
    const roomId = (searchParams ?? query)?.get("roomId") || undefined;
    const res = await listBrowserProfiles(roomId);
    return { handled: true, status: res.ok ? 200 : 400, payload: res };
  }
  if (cleanPath === "/api/browser/cookies") {
    const qs = searchParams ?? query;
    const roomId = qs?.get("roomId") || undefined;
    const profileId = qs?.get("profileId") || undefined;
    const res = await getLiveBrowserCookies({
      ...(roomId ? { roomId } : {}),
      ...(profileId ? { profileId } : {}),
    });
    return { handled: true, status: res.ok ? 200 : 400, payload: res };
  }

  // v0.4.0 Unified Workflow Net GET routes
  if (cleanPath === "/api/workflow-nets") {
    const nets = listWorkflowNets(store);
    return { handled: true, status: 200, payload: { ok: true, nets, workflowNets: nets } };
  }
  if (cleanPath === "/api/workflow-nets/runs") {
    const netId = (searchParams ?? query)?.get("netId") || undefined;
    const threadId = (searchParams ?? query)?.get("threadId") || undefined;
    return {
      handled: true,
      status: 200,
      payload: {
        ok: true,
        runs: listWorkflowNetRuns(store, {
          ...(netId ? { netId } : {}),
          ...(threadId ? { threadId } : {}),
        }),
      },
    };
  }

  return { handled: false };
}

export async function handleExtendedMutationRoute(
  store: ThreePaceStore,
  p2p: IrohP2pEngine | undefined,
  method: string,
  pathname: string,
  body: Record<string, unknown>,
  matchPath: (p: string, pat: string) => Record<string, string> | null,
  p2pSync?: P2pSyncCoordinator,
  reqCtx?: ExtRouteRequestContext,
): Promise<ExtRouteResult> {
  if (method === "POST" && pathname === "/api/engines/config") {
    const engines = saveEngineConfig(store.dataDir, body as SaveEngineConfigInput);
    return { handled: true, status: 200, payload: { ok: true, engines } };
  }

  if (method === "POST" && pathname === "/api/engines/accounts") {
    const created = addEngineAccount(store.dataDir, {
      engine: String(body.engine ?? "") as AiEngineId,
      label: String(body.label ?? ""),
      apiKey: typeof body.apiKey === "string" ? body.apiKey : undefined,
      baseUrl: typeof body.baseUrl === "string" ? body.baseUrl : undefined,
      defaultModel: typeof body.defaultModel === "string" ? body.defaultModel : undefined,
      proxyUrl: body.proxyUrl === null ? null : typeof body.proxyUrl === "string" ? body.proxyUrl : undefined,
      pending: Boolean(body.pending),
      setDefault: Boolean(body.setDefault),
      renewalDay: body.renewalDay === null ? null : typeof body.renewalDay === "number" ? body.renewalDay : typeof body.renewalDay === "string" && body.renewalDay.trim() ? Number(body.renewalDay) : undefined,
      monthlyCostUsd: body.monthlyCostUsd === null ? null : typeof body.monthlyCostUsd === "number" ? body.monthlyCostUsd : undefined,
      currency: body.currency === null ? null : typeof body.currency === "string" ? body.currency : undefined,
      billingCycle: body.billingCycle === null ? null : typeof body.billingCycle === "string" ? (body.billingCycle as "monthly" | "yearly" | "payg") : undefined,
      ...("quotaGuard" in body
        ? {
            quotaGuard:
              body.quotaGuard === null
                ? null
                : body.quotaGuard && typeof body.quotaGuard === "object"
                  ? (body.quotaGuard as AccountQuotaGuard)
                  : undefined,
          }
        : {}),
    } satisfies AddEngineAccountInput);
    return { handled: true, status: 200, payload: created };
  }

  if (method === "POST" && pathname === "/api/docs/previews") {
    ensureStartupFilesMirrorScheduled(store);
    const rawIds = Array.isArray(body.docIds) ? body.docIds : [];
    const docIds = rawIds
      .filter((id): id is string => typeof id === "string" && id.trim().length > 0)
      .slice(0, 80);
    const snap = store.getSnapshot();
    const byId = new Map<string, DocItem>();
    for (const d of snap.docs ?? []) byId.set(d.id, d);
    const previews: Record<string, DocCardPreviewData> = {};
    for (const id of docIds) {
      const doc = byId.get(id);
      if (doc) {
        previews[id] = extractDocCardPreview(doc);
      }
    }
    return { handled: true, status: 200, payload: { ok: true, previews } };
  }

  const materializeDocMatch =
    method === "POST" ? matchPath(pathname, "/api/docs/:docId/materialize-path") : null;
  if (materializeDocMatch?.docId) {
    let decodedDocId = materializeDocMatch.docId;
    try {
      decodedDocId = decodeURIComponent(decodedDocId);
    } catch {
      // keep raw
    }
    const result = materializeDocFilePath(store, decodedDocId);
    return { handled: true, status: result.ok ? 200 : 404, payload: result };
  }

  if (method === "POST" && pathname === "/api/files/sync-mirror") {
    try {
      const result = syncFilesMirror(store);
      return { handled: true, status: 200, payload: result };
    } catch (err) {
      return {
        handled: true,
        status: 500,
        payload: { ok: false, error: err instanceof Error ? err.message : String(err) },
      };
    }
  }

  if (pathname.startsWith("/_mail-lab/") || pathname.startsWith("/api/mail-hub/")) {
    const snap = store.getSnapshot();
    const assistantBot =
      (snap.me.assistantBotId ? snap.bots.find((b) => b.id === snap.me.assistantBotId) : null) ??
      snap.bots.find((b) => !b.isRemoteFriendBot) ??
      snap.bots[0] ??
      null;
    return handleMailHubApi(store.dataDir, method, pathname, body, {
      botId: assistantBot?.id ?? snap.me.assistantBotId,
      botName: assistantBot?.name,
      userName: snap.me.name,
    });
  }

  const directConnectMatch =
    method === "POST" ? matchPath(pathname, "/api/direct-apps/:slug/connect") : null;
  if (directConnectMatch?.slug) {
    const res = await connectDirectApp(store.dataDir, directConnectMatch.slug, {
      token: typeof body.token === "string" ? body.token : "",
      label: typeof body.label === "string" ? body.label : undefined,
    });
    return { handled: true, status: res.ok ? 200 : 400, payload: res };
  }

  const directDeleteMatch =
    method === "DELETE" ? matchPath(pathname, "/api/direct-apps/:slug") : null;
  if (directDeleteMatch?.slug) {
    const res = await disconnectDirectApp(store.dataDir, directDeleteMatch.slug);
    return { handled: true, status: res.ok ? 200 : 404, payload: res };
  }

  if (method === "POST" && pathname === "/api/inbox/import-history") {
    const importAll = body.all !== false;
    const days = typeof body.days === "number" && body.days > 0 ? Math.max(1, Math.min(3650, body.days)) : 0;
    const maxTotal = Math.max(50, Math.min(5000, Number(body.maxTotal ?? body.limit) || (importAll ? 2000 : 100)));
    const pageSize = Math.min(50, maxTotal);
    try {
      const cfg = loadComposioConfig(store);
      const gmailSlots = (cfg.accountSlots ?? []).filter(
        (s) => s.status === "connected" && String(s.appSlug ?? "").trim().toLowerCase() === "gmail",
      );
      const accountsToQuery: Array<{ connectedAccountId?: string | null; id?: string | null; label?: string }> =
        gmailSlots.length > 0 ? gmailSlots : [{}];

      const extractHeaderVal = (headers: unknown, target: string): string => {
        if (!Array.isArray(headers)) return "";
        const lower = target.toLowerCase();
        for (const h of headers) {
          if (h && typeof h === "object") {
            const rec = h as Record<string, unknown>;
            if (String(rec.name ?? "").toLowerCase() === lower) return String(rec.value ?? "").trim();
          }
        }
        return "";
      };

      const extractMimePart = (node: unknown, wantMime: "text/html" | "text/plain"): string => {
        if (!node || typeof node !== "object") return "";
        const rec = node as Record<string, unknown>;
        const mime = String(rec.mimeType ?? "").toLowerCase();
        const bodyObj = rec.body && typeof rec.body === "object" ? (rec.body as Record<string, unknown>) : null;
        if (mime === wantMime && typeof bodyObj?.data === "string" && bodyObj.data.trim()) {
          try {
            const b64 = bodyObj.data.replace(/-/g, "+").replace(/_/g, "/");
            const decoded = Buffer.from(b64, "base64").toString("utf8").trim();
            if (decoded) return decoded;
          } catch {
            // ignore decode failure
          }
        }
        if (Array.isArray(rec.parts)) {
          for (const part of rec.parts) {
            const found = extractMimePart(part, wantMime);
            if (found) return found;
          }
        }
        return "";
      };

      const unwrapPage = (raw: unknown): { list: Array<Record<string, unknown>>; nextPageToken: string | null } => {
        if (!raw || typeof raw !== "object") return { list: [], nextPageToken: null };
        const obj = raw as Record<string, unknown>;
        const d = obj.data && typeof obj.data === "object" ? (obj.data as Record<string, unknown>) : obj;
        const nextTokRaw = d.nextPageToken ?? d.next_page_token ?? obj.nextPageToken ?? obj.next_page_token;
        const nextPageToken = typeof nextTokRaw === "string" && nextTokRaw.trim() ? nextTokRaw.trim() : null;
        const candidates = [d.messages, d.emails, d.items, d.results, obj.messages, obj.emails, obj.items];
        for (const c of candidates) {
          if (Array.isArray(c)) {
            return {
              list: c.filter((x): x is Record<string, unknown> => Boolean(x && typeof x === "object")),
              nextPageToken,
            };
          }
        }
        return { list: [], nextPageToken };
      };

      const parseTs = (val: unknown): number => {
        if (typeof val === "number" && Number.isFinite(val)) return val > 1e12 ? val : val * 1000;
        if (typeof val === "string" && val.trim()) {
          const n = Number(val);
          if (Number.isFinite(n) && n > 1e9) return n > 1e12 ? n : n * 1000;
          const p = Date.parse(val);
          if (Number.isFinite(p)) return p;
        }
        return Date.now();
      };

      const fetched: Array<{
        msgId: string;
        threadId?: string;
        from: string;
        to?: string;
        subject: string;
        body: string;
        snippet: string;
        ts: number;
        accountId?: string;
        accountLabel?: string;
      }> = [];

      const seenMsgIds = new Set<string>();
      const baseQuery = !importAll && days > 0 ? `-in:trash -in:spam newer_than:${days}d` : "-in:trash -in:spam";
      let pagesFetched = 0;
      let cursorShifts = 0;

      for (const acc of accountsToQuery) {
        const targetAccountId = acc.connectedAccountId || acc.id || undefined;
        let pageToken: string | null = null;
        let beforeCursorSec: number | null =
          typeof body.beforeSec === "number" && Number.isFinite(body.beforeSec) && body.beforeSec > 0
            ? Math.floor(body.beforeSec)
            : null;
        let oldestFetchedTs = Number.POSITIVE_INFINITY;
        let justShiftedCursor = false;
        let hasMore = true;

        const tryShiftDateCursor = (): boolean => {
          if (!Number.isFinite(oldestFetchedTs) || oldestFetchedTs <= 0) return false;
          // Shift cursor to 1 second before the oldest fetched message (or step back 60s if stuck on same second)
          const nextSec = Math.floor(oldestFetchedTs / 1000);
          if (beforeCursorSec !== null && nextSec >= beforeCursorSec) return false;
          beforeCursorSec = nextSec;
          pageToken = null;
          justShiftedCursor = true;
          cursorShifts += 1;
          return true;
        };

        while (hasMore && fetched.length < maxTotal && pagesFetched < 100) {
          pagesFetched += 1;
          const activeQuery = beforeCursorSec !== null ? `${baseQuery} before:${beforeCursorSec}` : baseQuery;
          const args: Record<string, unknown> = {
            query: activeQuery,
            max_results: Math.min(pageSize, maxTotal - fetched.length),
            include_payload: true,
            ...(pageToken ? { page_token: pageToken } : {}),
          };
          const res = await executeComposioAppTool(
            store,
            "gmail",
            "GMAIL_FETCH_EMAILS",
            args,
            targetAccountId,
          ).catch(() => ({ ok: false, data: null }));
          if (!res.ok) {
            if (!justShiftedCursor && tryShiftDateCursor()) continue;
            break;
          }
          const { list, nextPageToken } = unwrapPage(res.data);
          if (list.length === 0) {
            if (!justShiftedCursor && tryShiftDateCursor()) continue;
            break;
          }

          let addedThisPage = 0;
          for (const m of list) {
            const labelIds = Array.isArray(m.labelIds) ? m.labelIds.map((l) => String(l).toUpperCase()) : [];
            if (labelIds.includes("TRASH") || labelIds.includes("SPAM")) continue;
            const msgId = String(m.messageId ?? m.id ?? "").trim();
            const payloadObj = m.payload && typeof m.payload === "object" ? (m.payload as Record<string, unknown>) : null;
            const headers = payloadObj?.headers ?? m.headers;
            const ts = parseTs(m.messageTimestamp ?? m.internalDate ?? m.date ?? extractHeaderVal(headers, "date"));
            if (ts > 0 && ts < oldestFetchedTs) oldestFetchedTs = ts;
            if (!msgId || seenMsgIds.has(msgId)) continue;
            seenMsgIds.add(msgId);
            addedThisPage += 1;

            const previewObj = m.preview && typeof m.preview === "object" ? (m.preview as Record<string, unknown>) : null;
            const from = String(m.sender ?? (typeof m.from === "string" ? m.from : "") ?? extractHeaderVal(headers, "from") ?? "").trim() || "Email";
            const to = String(m.to ?? extractHeaderVal(headers, "to") ?? "").trim() || undefined;
            const subject = String(m.subject ?? m.title ?? extractHeaderVal(headers, "subject") ?? "(无主题)").trim();
            const threadId = String(m.threadId ?? m.conversationId ?? "").trim() || undefined;
            const snippet = String(previewObj?.body ?? m.snippet ?? m.bodyPreview ?? "").trim();
            const htmlBody = extractMimePart(payloadObj, "text/html");
            const plainBody = extractMimePart(payloadObj, "text/plain");
            const rawBody =
              htmlBody ||
              (typeof m.messageText === "string" && m.messageText.trim() ? m.messageText.trim() : "") ||
              (typeof m.body === "string" && m.body.trim() ? m.body.trim() : "") ||
              plainBody ||
              snippet;

            fetched.push({
              msgId,
              threadId,
              from,
              to,
              subject,
              body: rawBody.slice(0, 200_000),
              snippet: snippet.slice(0, 400),
              ts,
              accountId: targetAccountId,
              accountLabel: acc.label || "Gmail",
            });
          }

          if (addedThisPage === 0) {
            if (!justShiftedCursor && tryShiftDateCursor()) continue;
            hasMore = false;
          } else if (nextPageToken && nextPageToken !== pageToken) {
            justShiftedCursor = false;
            pageToken = nextPageToken;
          } else if (list.length >= Math.min(pageSize, maxTotal - fetched.length) && tryShiftDateCursor()) {
            // Composio omitted nextPageToken despite returning a full page — continue with before:<oldestTs> cursor
            continue;
          } else {
            hasMore = false;
          }
        }
      }

      let importedCount = 0;
      let skippedCount = 0;
      store.mutate("inbox_import_history", (snap) => {
        const inbox = (snap.inbox ??= []);
        const existingSourceIds = new Set<string>();
        for (const it of inbox) {
          const rec = it as InboxItem & { emailMessageId?: string; sourceMessageId?: string; meta?: Record<string, unknown> };
          if (typeof rec.emailMessageId === "string") existingSourceIds.add(rec.emailMessageId);
          if (typeof rec.sourceMessageId === "string") existingSourceIds.add(rec.sourceMessageId);
          if (typeof rec.meta?.sourceMessageId === "string") existingSourceIds.add(rec.meta.sourceMessageId);
          if (typeof rec.meta?.emailMessageId === "string") existingSourceIds.add(rec.meta.emailMessageId);
        }
        for (const em of fetched) {
          if (existingSourceIds.has(em.msgId)) {
            skippedCount += 1;
            continue;
          }
          existingSourceIds.add(em.msgId);
          const item = {
            id: makeId("inbox"),
            kind: "email",
            bucket: "mail",
            sourceChannel: "gmail",
            fromNodeId: em.accountId || "gmail",
            fromName: em.from,
            title: em.subject,
            summary: em.snippet || em.body.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().slice(0, 180),
            body: em.body,
            read: true,
            status: "resolved",
            createdAt: em.ts,
            emailMessageId: em.msgId,
            ...(em.threadId ? { emailThreadId: em.threadId } : {}),
            emailFrom: em.from,
            ...(em.to ? { emailTo: em.to } : {}),
            emailSubject: em.subject,
            ...(em.accountId ? { emailAccountId: em.accountId } : {}),
          } as unknown as InboxItem;
          inbox.push(item);
          importedCount += 1;
        }
        inbox.sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0));
      });

      const oldestTs = fetched.reduce((min, em) => (em.ts > 0 && em.ts < min ? em.ts : min), Number.POSITIVE_INFINITY);
      return {
        handled: true,
        status: 200,
        payload: {
          ok: true,
          pagesFetched,
          cursorShifts,
          fetchedCount: fetched.length,
          importedCount,
          skippedCount,
          oldestAt: Number.isFinite(oldestTs) ? new Date(oldestTs).toISOString() : null,
        },
      };
    } catch (err) {
      return {
        handled: true,
        status: 500,
        payload: { ok: false, error: err instanceof Error ? err.message : String(err) },
      };
    }
  }

  if (method === "POST" && (pathname === "/_arena-solve/verify" || pathname === "/api/arena-solve/verify")) {
    const res = await verifyArenaSolveSubmission(body);
    return { handled: true, status: res.status, payload: res.payload };
  }

  if (method === "POST" && pathname === "/api/engines/accounts/risk-check") {
    const accountId = typeof body.accountId === "string" && body.accountId.trim() ? body.accountId.trim() : null;
    const engine = typeof body.engine === "string" && body.engine.trim() ? (body.engine.trim() as AiEngineId) : null;
    const payload = await runAccountsRiskCheck(store, { accountId, engine });
    return { handled: true, status: 200, payload };
  }

  if (method === "POST" && pathname === "/api/engines/accounts/active") {
    const res = setActiveEngineAccount(
      store.dataDir,
      String(body.engine ?? "") as AiEngineId,
      String(body.accountId ?? ""),
    );
    return { handled: true, status: 200, payload: res };
  }

  const renameAccParams =
    method === "PATCH"
      ? (matchPath(pathname, "/api/ai/accounts/:accountId") ?? matchPath(pathname, "/api/engines/accounts/:accountId"))
      : null;
  if (renameAccParams?.accountId) {
    try {
      const hasBillingOrExtra =
        "renewalDay" in body ||
        "monthlyCostUsd" in body ||
        "currency" in body ||
        "billingCycle" in body ||
        "quotaGuard" in body ||
        "apiKey" in body ||
        "baseUrl" in body ||
        "defaultModel" in body ||
        "proxyUrl" in body ||
        "pending" in body ||
        "engine" in body;
      if (hasBillingOrExtra) {
        const accountPatch: UpdateEngineAccountInput & { quotaGuard?: AccountQuotaGuard | null } = {
          label: typeof body.label === "string" ? body.label : undefined,
          apiKey: typeof body.apiKey === "string" ? body.apiKey : undefined,
          baseUrl: body.baseUrl === null ? null : typeof body.baseUrl === "string" ? body.baseUrl : undefined,
          defaultModel: body.defaultModel === null ? null : typeof body.defaultModel === "string" ? body.defaultModel : undefined,
          proxyUrl: body.proxyUrl === null ? null : typeof body.proxyUrl === "string" ? body.proxyUrl : undefined,
          pending: typeof body.pending === "boolean" ? body.pending : undefined,
          renewalDay: body.renewalDay === null ? null : typeof body.renewalDay === "number" ? body.renewalDay : typeof body.renewalDay === "string" && body.renewalDay.trim() ? Number(body.renewalDay) : undefined,
          monthlyCostUsd: body.monthlyCostUsd === null ? null : typeof body.monthlyCostUsd === "number" ? body.monthlyCostUsd : undefined,
          currency: body.currency === null ? null : typeof body.currency === "string" ? body.currency : undefined,
          billingCycle:
            body.billingCycle === null
              ? null
              : body.billingCycle === "monthly" || body.billingCycle === "yearly" || body.billingCycle === "payg"
                ? body.billingCycle
                : undefined,
          ...("quotaGuard" in body
            ? {
                quotaGuard:
                  body.quotaGuard === null
                    ? null
                    : body.quotaGuard && typeof body.quotaGuard === "object"
                      ? (body.quotaGuard as AccountQuotaGuard)
                      : undefined,
              }
            : {}),
        };
        const res = updateEngineAccount(store.dataDir, renameAccParams.accountId, accountPatch, store);
        return { handled: true, status: 200, payload: res };
      }
      const label = typeof body.label === "string" ? body.label : "";
      const res = renameEngineAccount(store.dataDir, renameAccParams.accountId, label, store);
      return { handled: true, status: 200, payload: res };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const status = msg.includes("not found") ? 404 : 400;
      return { handled: true, status, payload: { ok: false, error: msg } };
    }
  }

  const loginAccParams = method === "POST" ? matchPath(pathname, "/api/engines/accounts/:accountId/login") : null;
  if (loginAccParams?.accountId) {
    const res = launchEngineAccountLogin(store.dataDir, loginAccParams.accountId, store);
    return { handled: true, status: 200, payload: res };
  }

  const delAccParams = method === "DELETE" ? matchPath(pathname, "/api/engines/accounts/:accountId") : null;
  if (delAccParams?.accountId) {
    const res = deleteEngineAccount(store.dataDir, delAccParams.accountId);
    store.mutate("engine_account_deleted", (snap) => {
      for (const bot of snap.bots) {
        if (bot.accountProfileId === delAccParams.accountId) {
          bot.accountProfileId = null;
        }
      }
    });
    return { handled: true, status: 200, payload: res };
  }

  const stopParams = method === "POST" ? matchPath(pathname, "/api/threads/:threadId/stop") : null;
  if (stopParams?.threadId) {
    return { handled: true, status: 200, payload: stopThreadAiRun(store, stopParams.threadId) };
  }

  if (method === "POST" && pathname === "/api/p2p/ping") {
    const payload = p2p
      ? p2p.dispatchP2pJson("/api/p2p/ping", body)
      : { ok: true, pong: true, nodeId: store.getSnapshot().me.irohNodeId, name: store.getSnapshot().me.name, at: Date.now() };
    return { handled: true, status: 200, payload };
  }

  if (method === "POST" && pathname === "/api/p2p/message") {
    if (!p2p) return { handled: true, status: 503, payload: { ok: false, error: "P2P engine not initialized" } };
    return { handled: true, status: 200, payload: p2p.dispatchP2pJson("/api/p2p/message", body) };
  }

  if (method === "POST" && pathname === "/api/migrate/import") {
    const res = importWorkspaceBackupReadOnly(store, body as WorkspaceImportOptions);
    return { handled: true, status: 200, payload: res };
  }

  const continueParams = method === "POST" ? matchPath(pathname, "/api/threads/:threadId/continue") : null;
  if (continueParams?.threadId) {
    const threadId = decodeURIComponent(continueParams.threadId);
    const messageId = typeof body.messageId === "string" ? body.messageId.trim() : "";
    const botId = typeof body.botId === "string" && body.botId.trim() ? body.botId.trim() : undefined;
    const reuseMessageId =
      typeof body.reuseMessageId === "string" && body.reuseMessageId.trim()
        ? body.reuseMessageId.trim()
        : undefined;
    const resumeMode =
      body.resumeMode === "foreground" || body.resumeMode === "background"
        ? body.resumeMode
        : undefined;
    if (!messageId) {
      return { handled: true, status: 400, payload: { ok: false, error: "messageId is required" } };
    }
    const res = continueStoppedBotMessage(store, threadId, {
      messageId,
      botId,
      ...(reuseMessageId ? { reuseMessageId } : {}),
      ...(resumeMode ? { resumeMode } : {}),
    });
    if (!res.ok) {
      return { handled: true, status: res.status ?? 404, payload: { ok: false, error: res.error } };
    }
    return { handled: true, status: 200, payload: res };
  }

  const greenlightParams = method === "POST" ? matchPath(pathname, "/api/threads/:threadId/greenlight") : null;
  if (greenlightParams?.threadId) {
    const threadId = decodeURIComponent(greenlightParams.threadId);
    const requestedBotId = typeof body.botId === "string" && body.botId.trim() ? body.botId.trim() : undefined;
    const unlocked = unlockThreadOneShotGreenlight(store, threadId, requestedBotId);
    if (!unlocked.ok) {
      return { handled: true, status: 404, payload: { ok: false, error: unlocked.error } };
    }
    const autoTrigger = body.autoTrigger === true;
    const customPrompt = typeof body.prompt === "string" && body.prompt.trim() ? body.prompt.trim() : null;
    const payload: Record<string, unknown> = {
      ok: true,
      discussionState: unlocked.discussionState,
      ...(autoTrigger || customPrompt ? { prompt: customPrompt || "按已确认的方案开工执行吧" } : {}),
    };
    return { handled: true, status: 200, payload };
  }

  if (method === "POST" && pathname === "/api/internal/collab/dispatch-parallel") {
    const res = invokeRegisteredTool(store, {
      tool: "dispatch_parallel_tasks",
      botId: typeof body.fromBotId === "string" ? body.fromBotId : undefined,
      threadId: typeof body.threadId === "string" ? body.threadId : undefined,
      args: body,
    });
    return {
      handled: true,
      status: res.ok ? 200 : 400,
      payload: res.ok ? { ok: true, ...(res.data ?? {}) } : { ok: false, code: res.code, error: res.reason },
    };
  }

  if (method === "POST" && pathname === "/api/internal/collab/blind-review") {
    const res = invokeRegisteredTool(store, {
      tool: "start_blind_review",
      botId: typeof body.fromBotId === "string" ? body.fromBotId : undefined,
      threadId: typeof body.threadId === "string" ? body.threadId : undefined,
      args: body,
    });
    return {
      handled: true,
      status: res.ok ? 200 : 400,
      payload: res.ok ? { ok: true, ...(res.data ?? {}) } : { ok: false, code: res.code, error: res.reason },
    };
  }

  if (method === "POST" && pathname === "/api/internal/collab/start-loop") {
    const res = invokeRegisteredTool(store, {
      tool: "start_task_loop",
      botId: typeof body.botId === "string" ? body.botId : undefined,
      threadId: typeof body.threadId === "string" ? body.threadId : undefined,
      args: body,
    });
    return {
      handled: true,
      status: res.ok ? 200 : 400,
      payload: res.ok ? { ok: true, ...(res.data ?? {}) } : { ok: false, code: res.code, error: res.reason },
    };
  }

  if (method === "POST" && pathname === "/api/internal/collab/contact-member") {
    const res = invokeRegisteredTool(store, {
      tool: "contact_member",
      botId: typeof body.fromBotId === "string" ? body.fromBotId : undefined,
      threadId: typeof body.threadId === "string" ? body.threadId : undefined,
      args: body,
    });
    return {
      handled: true,
      status: res.ok ? 200 : 400,
      payload: res.ok ? { ok: true, ...(res.data ?? {}) } : { ok: false, code: res.code, error: res.reason },
    };
  }

  if (
    method === "POST" &&
    (pathname === "/api/internal/collab/coordinate" || pathname === "/api/internal/collab/coordinate-bots")
  ) {
    const parentThreadId = typeof body.parentThreadId === "string" ? body.parentThreadId.trim() : "";
    const fromBotId = typeof body.fromBotId === "string" ? body.fromBotId.trim() : "";
    const botIds = Array.isArray(body.botIds)
      ? body.botIds.map((x) => String(x ?? "").trim()).filter(Boolean)
      : typeof body.botId === "string" && body.botId.trim()
        ? [body.botId.trim()]
        : [];
    const message = typeof body.message === "string" ? body.message : "";
    const groupId = typeof body.groupId === "string" && body.groupId.trim() ? body.groupId.trim() : undefined;
    const hopDepth = typeof body.hopDepth === "number" && Number.isFinite(body.hopDepth) ? body.hopDepth : undefined;
    const target = body.target === "front" || body.target === "worker" ? body.target : undefined;
    const triggerAsync = typeof body.triggerAsync === "boolean" ? body.triggerAsync : undefined;

    const result = createAssignments(store, {
      parentThreadId,
      fromBotId,
      botIds,
      message,
      groupId,
      hopDepth,
      target,
      triggerAsync,
    });
    return { handled: true, status: result.ok ? 200 : 400, payload: result };
  }

  // v0.6.6 Free Workflow Compiler + Discussion Propose + Live Barge-In Steer/Stop
  if (
    method === "POST" &&
    (pathname === "/api/internal/workflow/compile-and-dispatch" ||
      pathname === "/api/workflows/compile-and-dispatch")
  ) {
    const threadId = typeof body.threadId === "string" ? body.threadId.trim() : "";
    const botId = typeof body.botId === "string" && body.botId.trim() ? body.botId.trim() : undefined;
    const spec =
      body.spec && typeof body.spec === "object"
        ? body.spec
        : body.workflow && typeof body.workflow === "object"
          ? body.workflow
          : body;
    const res = compileAndDispatchWorkflow(store, {
      threadId,
      botId,
      spec,
      forceExecute: body.forceExecute === true,
      triggerAsync: typeof body.triggerAsync === "boolean" ? body.triggerAsync : undefined,
    });
    return { handled: true, status: res.status, payload: res };
  }

  if (method === "POST" && pathname === "/api/internal/workflow/propose") {
    const threadId = typeof body.threadId === "string" ? body.threadId.trim() : "";
    const botId = typeof body.botId === "string" && body.botId.trim() ? body.botId.trim() : undefined;
    const spec =
      body.spec && typeof body.spec === "object"
        ? body.spec
        : body.workflow && typeof body.workflow === "object"
          ? body.workflow
          : body;
    const res = proposeWorkflow(store, { threadId, botId, spec });
    return { handled: true, status: res.status, payload: res };
  }

  const patchProposedParams = method === "PATCH" ? matchPath(pathname, "/api/workflows/proposed/:taskLineId") : null;
  if (patchProposedParams?.taskLineId) {
    const res = patchProposedWorkflow(store, patchProposedParams.taskLineId, body);
    return { handled: true, status: res.status, payload: res };
  }

  const startProposedParams =
    method === "POST"
      ? (matchPath(pathname, "/api/workflows/proposed/:taskLineId/start") ??
          matchPath(pathname, "/api/workflows/:taskLineId/start-proposed"))
      : null;
  if (startProposedParams?.taskLineId) {
    const res = startProposedWorkflow(store, startProposedParams.taskLineId, {
      triggerAsync: typeof body.triggerAsync === "boolean" ? body.triggerAsync : undefined,
    });
    return { handled: true, status: res.status, payload: res };
  }

  const resolveWorkflowGateParams =
    method === "POST"
      ? (matchPath(pathname, "/api/workflows/:taskLineId/resolve-gate") ??
          matchPath(pathname, "/api/workflows/proposed/:taskLineId/resolve-gate"))
      : null;
  if (resolveWorkflowGateParams?.taskLineId) {
    const rawDecision = typeof body.decision === "string" ? body.decision.trim() : "";
    const decision = (rawDecision === "approve" || rawDecision === "rework"
      ? rawDecision
      : rawDecision) as "approve" | "rework";
    const feedback = typeof body.feedback === "string" ? body.feedback : undefined;
    const actorUserId =
      typeof body.actorUserId === "string" && body.actorUserId.trim()
        ? body.actorUserId.trim()
        : undefined;
    const res = resolveWorkflowApprovalGate(store, resolveWorkflowGateParams.taskLineId, {
      decision,
      ...(feedback !== undefined ? { feedback } : {}),
      ...(actorUserId ? { actorUserId } : {}),
      ...(typeof body.triggerAsync === "boolean" ? { triggerAsync: body.triggerAsync } : {}),
    });
    return { handled: true, status: res.status, payload: res };
  }

  if (method === "POST" && pathname === "/api/internal/workflow/steer") {
    const threadId = typeof body.threadId === "string" ? body.threadId.trim() : "";
    const taskLineId =
      typeof body.taskLineId === "string" && body.taskLineId.trim() ? body.taskLineId.trim() : undefined;
    const botId = typeof body.botId === "string" && body.botId.trim() ? body.botId.trim() : undefined;
    const instruction = typeof body.instruction === "string" ? body.instruction : "";
    const addSteps = Array.isArray(body.addSteps)
      ? (body.addSteps as Array<{ title: string; instruction?: string; role?: string }>)
      : undefined;
    const res = steerWorkflow(store, { threadId, taskLineId, botId, instruction, addSteps });
    return { handled: true, status: res.status, payload: res };
  }

  if (method === "POST" && pathname === "/api/internal/workflow/stop") {
    const threadId = typeof body.threadId === "string" ? body.threadId.trim() : undefined;
    const taskLineId =
      typeof body.taskLineId === "string" && body.taskLineId.trim() ? body.taskLineId.trim() : undefined;
    const botId = typeof body.botId === "string" && body.botId.trim() ? body.botId.trim() : undefined;
    const res = stopWorkflow(store, { threadId, taskLineId, botId });
    return { handled: true, status: res.status, payload: res };
  }

  if (method === "POST" && pathname === "/api/internal/collab/spawn-workers") {
    const parentThreadId = typeof body.parentThreadId === "string" ? body.parentThreadId.trim() : "";
    const fromBotId = typeof body.fromBotId === "string" ? body.fromBotId.trim() : "";
    const workers = Array.isArray(body.workers) ? (body.workers as SpawnWorkerSpec[]) : [];
    const mode =
      body.mode === "solo" || body.mode === "parallel" || body.mode === "self_claim" || body.mode === "blind"
        ? (body.mode as WorkflowExecutionMode)
        : undefined;
    const title = typeof body.title === "string" && body.title.trim() ? body.title.trim() : undefined;
    const specEnabled = typeof body.specEnabled === "boolean" ? body.specEnabled : undefined;
    const approvalRequired = typeof body.approvalRequired === "boolean" ? body.approvalRequired : undefined;
    const approved = typeof body.approved === "boolean" ? body.approved : undefined;
    const taskLineId = typeof body.taskLineId === "string" && body.taskLineId.trim() ? body.taskLineId.trim() : undefined;
    const steps = Array.isArray(body.steps) ? (body.steps as LiveTaskCardPayload["steps"]) : undefined;
    const claimTasks = Array.isArray(body.claimTasks) ? (body.claimTasks as SpawnClaimTaskInput[]) : undefined;
    const modelTier = typeof body.modelTier === "string" && body.modelTier.trim() ? (body.modelTier.trim() as SpawnWorkersInput["modelTier"]) : undefined;
    const domain = typeof body.domain === "string" && body.domain.trim() ? (body.domain.trim() as SpawnWorkersInput["domain"]) : undefined;
    const hopDepth = typeof body.hopDepth === "number" && Number.isFinite(body.hopDepth) ? body.hopDepth : undefined;
    const triggerAsync = typeof body.triggerAsync === "boolean" ? body.triggerAsync : undefined;

    const result = spawnWorkers(store, {
      parentThreadId,
      fromBotId,
      workers,
      mode,
      title,
      specEnabled,
      approvalRequired,
      approved,
      taskLineId,
      steps,
      claimTasks,
      modelTier,
      domain,
      hopDepth,
      triggerAsync,
    });
    return { handled: true, status: result.ok ? 200 : 400, payload: result };
  }

  const patchTaskCardParams = method === "PATCH" ? matchPath(pathname, "/api/task-cards/:taskLineId") : null;
  if (patchTaskCardParams?.taskLineId) {
    const patchPayload = {
      ...(typeof body.title === "string" ? { title: body.title } : {}),
      ...(body.mode === "solo" || body.mode === "parallel" || body.mode === "self_claim" || body.mode === "blind"
        ? { mode: body.mode as WorkflowExecutionMode }
        : {}),
      ...(typeof body.specEnabled === "boolean" ? { specEnabled: body.specEnabled } : {}),
      ...(Array.isArray(body.steps) ? { steps: body.steps as LiveTaskCardPayload["steps"] } : {}),
      ...(Array.isArray(body.workers) ? { workers: body.workers as LiveTaskWorkerSlot[] } : {}),
      ...(body.claimPool && typeof body.claimPool === "object"
        ? { claimPool: body.claimPool as LiveTaskCardPayload["claimPool"] }
        : {}),
    };
    const res = patchLiveTaskCard(store, patchTaskCardParams.taskLineId, patchPayload);
    if (!res.ok && p2pSync) {
      const relayed = await p2pSync.relayTaskCardAction(
        patchTaskCardParams.taskLineId,
        "patch",
        patchPayload as Record<string, unknown>,
      );
      return { handled: true, status: relayed.ok ? 200 : 404, payload: relayed };
    }
    return { handled: true, status: res.ok ? 200 : 404, payload: res };
  }

  const approveTaskCardParams = method === "POST" ? matchPath(pathname, "/api/task-cards/:taskLineId/approve") : null;
  if (approveTaskCardParams?.taskLineId) {
    const triggerAsync = typeof body.triggerAsync === "boolean" ? body.triggerAsync : undefined;
    const res = approveLiveTaskCard(store, approveTaskCardParams.taskLineId, { triggerAsync });
    if (!res.ok && p2pSync) {
      const relayed = await p2pSync.relayTaskCardAction(
        approveTaskCardParams.taskLineId,
        "approve",
        triggerAsync !== undefined ? { triggerAsync } : undefined,
      );
      return { handled: true, status: relayed.ok ? 200 : 404, payload: relayed };
    }
    return { handled: true, status: res.ok ? 200 : 404, payload: res };
  }

  const cancelTaskCardParams = method === "POST" ? matchPath(pathname, "/api/task-cards/:taskLineId/cancel") : null;
  if (cancelTaskCardParams?.taskLineId) {
    const res = cancelLiveTaskCard(store, cancelTaskCardParams.taskLineId);
    if (!res.ok && p2pSync) {
      const relayed = await p2pSync.relayTaskCardAction(cancelTaskCardParams.taskLineId, "cancel");
      return { handled: true, status: relayed.ok ? 200 : 404, payload: relayed };
    }
    return { handled: true, status: res.ok ? 200 : 404, payload: res };
  }

  const stopTaskCardParams = method === "POST" ? matchPath(pathname, "/api/task-cards/:taskLineId/stop") : null;
  if (stopTaskCardParams?.taskLineId) {
    const res = stopTaskLineById(store, stopTaskCardParams.taskLineId);
    if (!res.ok && p2pSync) {
      const relayed = await p2pSync.relayTaskCardAction(stopTaskCardParams.taskLineId, "stop");
      return { handled: true, status: relayed.ok ? 200 : 404, payload: relayed };
    }
    return { handled: true, status: res.ok ? 200 : 404, payload: res };
  }

  const addTaskCardParams = method === "POST" ? matchPath(pathname, "/api/task-cards/:taskLineId/add-task") : null;
  if (addTaskCardParams?.taskLineId) {
    const res = addMidFlightTaskToTaskCard(store, addTaskCardParams.taskLineId, {
      title: String(body.title ?? ""),
      assigneeBotId: typeof body.assigneeBotId === "string" ? body.assigneeBotId : undefined,
      description: typeof body.description === "string" ? body.description : undefined,
      kind: typeof body.kind === "string" ? body.kind : undefined,
    });
    let kickedOff = false;
    if (
      res.ok &&
      res.shouldKickoff &&
      res.threadId &&
      res.assigneeBotId &&
      body.kickoff !== false &&
      process.env.THREE_PACE_TEST_MODE !== "1" &&
      !process.env.VITEST
    ) {
      try {
        dispatchBotToThread(store, {
          fromBotId: res.assigneeBotId,
          targetThreadId: res.threadId,
          text: `[热插单子任务] ${res.addedStep?.title ?? ""}\n${res.addedStep?.prompt ?? ""}`.trim(),
        });
        kickedOff = true;
      } catch {
        kickedOff = false;
      }
    }
    return {
      handled: true,
      status: res.status ?? (res.ok ? 200 : 400),
      payload: { ...res, kickedOff },
    };
  }

  // v0.3.0 Paginated Interview Engine mutation routes
  if (method === "POST" && pathname === "/api/interview/start") {
    const res = await startInterviewSession(store, {
      threadId: String(body.threadId ?? ""),
      botId: typeof body.botId === "string" ? body.botId : undefined,
      topic: String(body.topic ?? ""),
      questions: Array.isArray(body.questions) ? (body.questions as InterviewQuestion[]) : undefined,
    });
    return { handled: true, status: res.status ?? (res.ok ? 200 : 400), payload: res };
  }
  const interviewAnswerParams = method === "POST" ? matchPath(pathname, "/api/interview/:id/answer") : null;
  if (interviewAnswerParams?.id) {
    const answers = Array.isArray(body.answers)
      ? (body.answers as Array<{ questionId: string; answer: string | string[]; customText?: string }>)
      : [];
    const res = await submitInterviewAnswers(store, interviewAnswerParams.id, answers);
    return { handled: true, status: res.status ?? (res.ok ? 200 : 400), payload: res };
  }
  const interviewCancelParams = method === "POST" ? matchPath(pathname, "/api/interview/:id/cancel") : null;
  if (interviewCancelParams?.id) {
    const res = cancelInterviewSession(store, interviewCancelParams.id);
    return { handled: true, status: res.status ?? (res.ok ? 200 : 404), payload: res };
  }

  // v0.3.2 Design First Spec Commit route
  if (method === "POST" && pathname === "/api/design-spec/commit") {
    const res = commitDesignSpec(store, {
      threadId: String(body.threadId ?? ""),
      botId: typeof body.botId === "string" ? body.botId : undefined,
      title: typeof body.title === "string" ? body.title : undefined,
      specMarkdown: String(body.specMarkdown ?? ""),
      projectId:
        body.projectId === null
          ? null
          : typeof body.projectId === "string" && body.projectId.trim()
            ? body.projectId.trim()
            : undefined,
      autoWakeExecution: body.autoWakeExecution === true,
      skipAutoWake: body.skipAutoWake === true,
    });
    if (res.ok && res.message && res.threadId) {
      pushMessageToP2pIfRegistered(store, res.threadId, res.message);
    }
    let autoWokeExecution = false;
    if (
      res.ok &&
      res.shouldAutoWake &&
      res.botId &&
      res.threadId &&
      res.autoWakeText &&
      process.env.THREE_PACE_TEST_MODE !== "1" &&
      !process.env.VITEST
    ) {
      try {
        dispatchBotToThread(store, {
          fromBotId: res.botId,
          targetThreadId: res.threadId,
          text: res.autoWakeText,
        });
        autoWokeExecution = true;
      } catch {
        autoWokeExecution = false;
      }
    }
    return {
      handled: true,
      status: res.status ?? (res.ok ? 200 : 400),
      payload: { ...res, autoWokeExecution },
    };
  }

  // v0.3.2 Poteto Mistake-to-Guardrail Engine routes
  if (method === "POST" && pathname === "/api/guardrails/from-mistake") {
    const rawNote =
      typeof body.note === "string" && body.note.trim()
        ? body.note
        : typeof body.mistakeText === "string"
          ? body.mistakeText
          : String(body.note ?? body.mistakeText ?? "");
    const rawMessageId =
      typeof body.messageId === "string" && body.messageId.trim()
        ? body.messageId
        : typeof body.sourceMessageId === "string" && body.sourceMessageId.trim()
          ? body.sourceMessageId
          : undefined;
    const res = createGuardrailFromMistake(store, {
      threadId: typeof body.threadId === "string" ? body.threadId : undefined,
      messageId: rawMessageId,
      botId: typeof body.botId === "string" ? body.botId : undefined,
      projectId: typeof body.projectId === "string" ? body.projectId : undefined,
      note: rawNote,
      scope: body.scope === "project" ? "project" : body.scope === "bot" ? "bot" : undefined,
    });
    return { handled: true, status: res.status ?? (res.ok ? 200 : 400), payload: res };
  }
  const patchBotGuardrailParams =
    method === "PATCH" ? matchPath(pathname, "/api/bots/:botId/guardrails/:ruleId") : null;
  if (patchBotGuardrailParams?.botId && patchBotGuardrailParams?.ruleId) {
    const res = toggleGuardrailRule(store, {
      scope: "bot",
      targetId: patchBotGuardrailParams.botId,
      ruleId: patchBotGuardrailParams.ruleId,
      patch: {
        ...(typeof body.enabled === "boolean" ? { enabled: body.enabled } : {}),
        ...(body.policy === "allow" || body.policy === "confirm" || body.policy === "deny"
          ? { policy: body.policy }
          : {}),
        ...(typeof body.name === "string" ? { name: body.name } : {}),
        ...(typeof body.description === "string" ? { description: body.description } : {}),
        ...(typeof body.pattern === "string" ? { pattern: body.pattern } : {}),
      },
    });
    return { handled: true, status: res.status ?? (res.ok ? 200 : 404), payload: res };
  }
  const deleteBotGuardrailParams =
    method === "DELETE" ? matchPath(pathname, "/api/bots/:botId/guardrails/:ruleId") : null;
  if (deleteBotGuardrailParams?.botId && deleteBotGuardrailParams?.ruleId) {
    const res = deleteGuardrailRule(store, {
      scope: "bot",
      targetId: deleteBotGuardrailParams.botId,
      ruleId: deleteBotGuardrailParams.ruleId,
    });
    return { handled: true, status: res.status ?? (res.ok ? 200 : 404), payload: res };
  }
  const patchProjectGuardrailParams =
    method === "PATCH" ? matchPath(pathname, "/api/projects/:projectId/guardrails/:ruleId") : null;
  if (patchProjectGuardrailParams?.projectId && patchProjectGuardrailParams?.ruleId) {
    const res = toggleGuardrailRule(store, {
      scope: "project",
      targetId: patchProjectGuardrailParams.projectId,
      ruleId: patchProjectGuardrailParams.ruleId,
      patch: {
        ...(typeof body.enabled === "boolean" ? { enabled: body.enabled } : {}),
        ...(body.policy === "allow" || body.policy === "confirm" || body.policy === "deny"
          ? { policy: body.policy }
          : {}),
        ...(typeof body.name === "string" ? { name: body.name } : {}),
        ...(typeof body.description === "string" ? { description: body.description } : {}),
        ...(typeof body.pattern === "string" ? { pattern: body.pattern } : {}),
      },
    });
    return { handled: true, status: res.status ?? (res.ok ? 200 : 404), payload: res };
  }
  const deleteProjectGuardrailParams =
    method === "DELETE" ? matchPath(pathname, "/api/projects/:projectId/guardrails/:ruleId") : null;
  if (deleteProjectGuardrailParams?.projectId && deleteProjectGuardrailParams?.ruleId) {
    const res = deleteGuardrailRule(store, {
      scope: "project",
      targetId: deleteProjectGuardrailParams.projectId,
      ruleId: deleteProjectGuardrailParams.ruleId,
    });
    return { handled: true, status: res.status ?? (res.ok ? 200 : 404), payload: res };
  }

  // v0.3.0 Restart Task Protection & Loop Engine 2.0 routes
  if (method === "POST" && pathname === "/api/runtime/prepare-restart") {
    const mode = body.mode === "wait_round" ? "wait_round" : "checkpoint_now";
    return { handled: true, status: 200, payload: prepareLoopsForRestart(store, mode) };
  }
  const loopStartParams = method === "POST" ? matchPath(pathname, "/api/threads/:threadId/loop/start") : null;
  if (loopStartParams?.threadId) {
    const started = startThreadLoop(store, {
      threadId: loopStartParams.threadId,
      botId: typeof body.botId === "string" ? body.botId : "",
      goalPrompt: String(body.goalPrompt ?? ""),
      maxRounds:
        body.maxRounds === null || typeof body.maxRounds === "number"
          ? (body.maxRounds as number | null)
          : undefined,
      taskLineId: typeof body.taskLineId === "string" ? body.taskLineId : undefined,
      verifyCommand: typeof body.verifyCommand === "string" ? body.verifyCommand : null,
      intervalMs: typeof body.intervalMs === "number" ? body.intervalMs : null,
    });
    return { handled: true, status: 200, payload: { ok: true, ...started } };
  }
  const loopAdvanceParams = method === "POST" ? matchPath(pathname, "/api/threads/:threadId/loop/advance") : null;
  if (loopAdvanceParams?.threadId) {
    const statusRaw = String(body.status ?? "failed");
    const status: "passed" | "failed" | "no_progress" =
      statusRaw === "passed" || statusRaw === "no_progress" ? statusRaw : "failed";
    const advanced = await advanceLoopRoundWithVerify(
      store,
      loopAdvanceParams.threadId,
      {
        summary: String(body.summary ?? ""),
        metric: typeof body.metric === "string" ? body.metric : null,
        status,
      },
      {
        autoDispatch: body.autoDispatch === true,
        verifyCwd: typeof body.verifyCwd === "string" ? body.verifyCwd : undefined,
      },
    );
    return { handled: true, status: advanced.ok ? 200 : 404, payload: advanced };
  }

  // v0.3.0 Parallel Git Worktree Auto-Isolation routes
  if (method === "POST" && pathname === "/api/worktrees/allocate") {
    const res = await allocateWorktree(store.dataDir, {
      repoPath: String(body.repoPath ?? ""),
      taskId: String(body.taskId ?? ""),
      label: typeof body.label === "string" ? body.label : undefined,
    });
    return { handled: true, status: res.status ?? (res.ok ? 200 : 400), payload: res };
  }
  const mergeWtParams = method === "POST" ? matchPath(pathname, "/api/worktrees/:id/merge") : null;
  if (mergeWtParams?.id) {
    const res = await mergeWorktree(store.dataDir, mergeWtParams.id, {
      commitMessage: typeof body.commitMessage === "string" ? body.commitMessage : undefined,
    });
    return { handled: true, status: res.statusCode ?? (res.ok ? 200 : 400), payload: res };
  }
  const delWtParams = method === "DELETE" ? matchPath(pathname, "/api/worktrees/:id") : null;
  if (delWtParams?.id) {
    const res = await removeWorktree(store.dataDir, delWtParams.id);
    return { handled: true, status: res.statusCode ?? (res.ok ? 200 : 404), payload: res };
  }

  // v0.3.0 Zero-AI Deterministic Script Routines routes
  if (method === "POST" && pathname === "/api/script-routines") {
    const res = createScriptRoutine(store, body as Partial<ScriptRoutineConfig>);
    return { handled: true, status: res.status ?? (res.ok ? 200 : 400), payload: res };
  }
  const runScriptRoutineParams = method === "POST" ? matchPath(pathname, "/api/script-routines/:id/run") : null;
  if (runScriptRoutineParams?.id) {
    const res = await runScriptRoutine(store, runScriptRoutineParams.id);
    return { handled: true, status: res.status ?? (res.ok ? 200 : 404), payload: res };
  }
  const patchScriptRoutineParams = method === "PATCH" ? matchPath(pathname, "/api/script-routines/:id") : null;
  if (patchScriptRoutineParams?.id) {
    const res = patchScriptRoutine(store, patchScriptRoutineParams.id, body as Partial<ScriptRoutineConfig>);
    return { handled: true, status: res.status ?? (res.ok ? 200 : 404), payload: res };
  }
  const delScriptRoutineParams = method === "DELETE" ? matchPath(pathname, "/api/script-routines/:id") : null;
  if (delScriptRoutineParams?.id) {
    const res = deleteScriptRoutine(store, delScriptRoutineParams.id);
    return { handled: true, status: res.status ?? (res.ok ? 200 : 404), payload: res };
  }

  // v0.3.0 Event Triggers CRUD routes
  if (method === "POST" && pathname === "/api/event-triggers") {
    const res = createEventTrigger(store, body as Partial<EventTriggerRule>);
    return { handled: true, status: res.status ?? (res.ok ? 200 : 400), payload: res };
  }
  const patchTriggerParams = method === "PATCH" ? matchPath(pathname, "/api/event-triggers/:id") : null;
  if (patchTriggerParams?.id) {
    const res = patchEventTrigger(store, patchTriggerParams.id, body as Partial<EventTriggerRule>);
    return { handled: true, status: res.status ?? (res.ok ? 200 : 404), payload: res };
  }
  const delTriggerParams = method === "DELETE" ? matchPath(pathname, "/api/event-triggers/:id") : null;
  if (delTriggerParams?.id) {
    const res = deleteEventTrigger(store, delTriggerParams.id);
    return { handled: true, status: res.status ?? (res.ok ? 200 : 404), payload: res };
  }

  const rewritePromptParams =
    method === "POST" ? matchPath(pathname, "/api/task-cards/:taskLineId/rewrite-prompt") : null;
  if (rewritePromptParams?.taskLineId) {
    const draftText = typeof body.draft === "string" ? body.draft.trim() : "";
    if (!draftText) {
      return { handled: true, status: 400, payload: { ok: false, error: "draft 不能为空" } };
    }
    const extraCtx = typeof body.context === "string" ? body.context.trim() : "";
    const requestedBotId = typeof body.botId === "string" ? body.botId.trim() : "";
    const snap = store.getSnapshot();
    const tl = (snap.taskLines ?? []).find((t) => t.id === rewritePromptParams.taskLineId);
    const bot =
      (requestedBotId ? snap.bots.find((b) => b.id === requestedBotId) : undefined) ??
      (tl?.leadBotId ? snap.bots.find((b) => b.id === tl.leadBotId) : undefined) ??
      snap.bots[0];

    const fallbackRewrite = () => {
      const cleaned = draftText.replace(/\s+/g, " ").trim();
      const ctxLine = extraCtx ? `\n背景约束：${extraCtx.slice(0, 300)}` : "";
      return `目标：${cleaned}${ctxLine}\n执行要求：\n1. 明确范围与边界条件，先核实相关文件与现状。\n2. 直接产出可落地的修改或结构化结论，并附验证结果。`;
    };

    const isTestMode = process.env.THREE_PACE_TEST_MODE === "1" || Boolean(process.env.VITEST);
    if (isTestMode || !bot) {
      return { handled: true, status: 200, payload: { ok: true, rewritten: fallbackRewrite() } };
    }

    const rewriteInstruction = [
      "请将以下用户的粗略草稿改写为清晰、具体、可直接交给 AI 执行代理的中文执行指令（只输出改写后的指令正文，不要寒暄或解释）：",
      extraCtx ? `\n[上下文]\n${extraCtx.slice(0, 1200)}` : "",
      `\n[用户草稿]\n${draftText}`,
    ]
      .filter(Boolean)
      .join("\n");

    try {
      const out = (
        await runSinglePrompt(store, {
          bot,
          systemContext: "",
          userPrompt: rewriteInstruction,
          rawPromptMode: true,
          disableCollabMcp: true,
        })
      ).trim();
      return { handled: true, status: 200, payload: { ok: true, rewritten: out || fallbackRewrite() } };
    } catch {
      return { handled: true, status: 200, payload: { ok: true, rewritten: fallbackRewrite() } };
    }
  }

  const adoptBlindParams =
    method === "POST" ? matchPath(pathname, "/api/task-cards/:taskLineId/adopt-blind") : null;
  if (adoptBlindParams?.taskLineId) {
    const workerId = typeof body.workerId === "string" ? body.workerId.trim() : "";
    const res = adoptBlindContender(store, adoptBlindParams.taskLineId, workerId);
    return { handled: true, status: res.ok ? 200 : 400, payload: res };
  }

  const saveBlindRefParams =
    method === "POST" ? matchPath(pathname, "/api/task-cards/:taskLineId/save-blind-reference") : null;
  if (saveBlindRefParams?.taskLineId) {
    const res = saveBlindReferenceToModelLab(store, saveBlindRefParams.taskLineId);
    const status = res.ok ? 200 : res.error?.includes("not found") ? 404 : 400;
    return { handled: true, status, payload: res };
  }

  const adoptModelLabRunParams =
    method === "POST" ? matchPath(pathname, "/api/model-lab/runs/:runId/adopt") : null;
  if (adoptModelLabRunParams?.runId) {
    const res = adoptModelLabRunOutput(store, adoptModelLabRunParams.runId, {
      candidateId:
        typeof body.candidateId === "string"
          ? body.candidateId
          : typeof body.winnerId === "string"
            ? body.winnerId
            : typeof body.contestantId === "string"
              ? body.contestantId
              : undefined,
      mode:
        body.mode === "doc" || body.mode === "thread" || body.mode === "both"
          ? body.mode
          : undefined,
      threadId: typeof body.threadId === "string" ? body.threadId : null,
      projectId: typeof body.projectId === "string" ? body.projectId : null,
      title: typeof body.title === "string" ? body.title : undefined,
    });
    return { handled: true, status: res.status, payload: res };
  }

  const delModelLabRunParams = method === "DELETE" ? matchPath(pathname, "/api/model-lab/runs/:id") : null;
  if (delModelLabRunParams?.id) {
    const deleted = deleteModelLabRun(store.dataDir, delModelLabRunParams.id);
    if (!deleted) {
      return { handled: true, status: 404, payload: { ok: false, error: `Model Lab run not found: ${delModelLabRunParams.id}` } };
    }
    return { handled: true, status: 200, payload: { ok: true, id: delModelLabRunParams.id } };
  }

  if (method === "PUT" && pathname === "/api/model-lab/tier-routing") {
    const config = saveModelTierRouting(store, body);
    return { handled: true, status: 200, payload: { ok: true, config } };
  }

  if (method === "POST" && pathname === "/api/model-lab/tier-routing/reset") {
    const config = resetModelTierRouting(store);
    return { handled: true, status: 200, payload: { ok: true, config } };
  }

  if (method === "POST" && pathname === "/api/arena/sessions") {
    try {
      const session = createAndStartArenaV2Session(store, {
        prompt: typeof body.prompt === "string" ? body.prompt : "",
        mediaKind:
          body.mediaKind === "code" ||
          body.mediaKind === "image" ||
          body.mediaKind === "video" ||
          body.mediaKind === "text" ||
          body.mediaKind === "auto"
            ? (body.mediaKind as ArenaMediaKind | "auto")
            : undefined,
        contestants: Array.isArray(body.contestants) ? (body.contestants as CreateArenaV2SessionInput["contestants"]) : [],
        judges: Array.isArray(body.judges) ? (body.judges as CreateArenaV2SessionInput["judges"]) : [],
      });
      return { handled: true, status: 200, payload: { ok: true, session } };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return { handled: true, status: 400, payload: { ok: false, error: msg } };
    }
  }

  if (method === "POST" && pathname === "/api/arena/prompt-bank") {
    try {
      const item = addArenaPromptBankItem(store.dataDir, {
        title: typeof body.title === "string" ? body.title : "",
        prompt: typeof body.prompt === "string" ? body.prompt : "",
        category: typeof body.category === "string" ? body.category : undefined,
      });
      return {
        handled: true,
        status: 200,
        payload: { ok: true, item, items: listArenaPromptBank(store.dataDir) },
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return { handled: true, status: 400, payload: { ok: false, error: msg } };
    }
  }

  const delPromptBankParams = method === "DELETE" ? matchPath(pathname, "/api/arena/prompt-bank/:id") : null;
  if (delPromptBankParams?.id) {
    const deleted = deleteArenaPromptBankItem(store.dataDir, delPromptBankParams.id);
    if (!deleted) {
      return {
        handled: true,
        status: 404,
        payload: { ok: false, error: `Prompt bank item not found or is built-in: ${delPromptBankParams.id}` },
      };
    }
    return { handled: true, status: 200, payload: { ok: true, id: delPromptBankParams.id } };
  }

  const arenaApproveParams =
    method === "POST" ? matchPath(pathname, "/api/arena/sessions/:id/contestants/:contestantId/approve") : null;
  if (arenaApproveParams?.id && arenaApproveParams?.contestantId) {
    try {
      const session = approveArenaV2Contestant(store, arenaApproveParams.id, arenaApproveParams.contestantId);
      return { handled: true, status: 200, payload: { ok: true, session } };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const status = msg.includes("not found") ? 404 : 400;
      return { handled: true, status, payload: { ok: false, error: msg } };
    }
  }

  const arenaStopParams =
    method === "POST" ? matchPath(pathname, "/api/arena/sessions/:id/contestants/:cid/stop") : null;
  if (arenaStopParams?.id && arenaStopParams?.cid) {
    try {
      const session = await stopArenaV2Contestant(store, arenaStopParams.id, arenaStopParams.cid);
      return { handled: true, status: 200, payload: { ok: true, session } };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const status = msg.includes("not found") ? 404 : 400;
      return { handled: true, status, payload: { ok: false, error: msg } };
    }
  }

  const arenaHumanScoresParams =
    method === "POST" ? matchPath(pathname, "/api/arena/sessions/:id/human-scores") : null;
  if (arenaHumanScoresParams?.id) {
    try {
      const rawScores = Array.isArray(body.scores)
        ? body.scores
            .filter((s): s is Record<string, unknown> => Boolean(s && typeof s === "object"))
            .map((s) => ({
              contestantId: String(s.contestantId ?? "").trim(),
              score: Number(s.score),
              ...(typeof s.comment === "string" ? { comment: s.comment } : {}),
            }))
        : [];
      const judgeId = typeof body.judgeId === "string" && body.judgeId.trim() ? body.judgeId.trim() : undefined;
      const revealNow = body.revealNow === true || body.reveal === true;
      const excludeFromRanking = typeof body.excludeFromRanking === "boolean" ? body.excludeFromRanking : undefined;
      const session = submitArenaV2HumanScores(store, arenaHumanScoresParams.id, rawScores, {
        judgeId,
        revealNow,
        excludeFromRanking,
      });
      return { handled: true, status: 200, payload: { ok: true, session } };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const status = msg.includes("not found") ? 404 : 400;
      return { handled: true, status, payload: { ok: false, error: msg } };
    }
  }

  const arenaRevealParams = method === "POST" ? matchPath(pathname, "/api/arena/sessions/:id/reveal") : null;
  if (arenaRevealParams?.id) {
    try {
      const excludeFromRanking = typeof body.excludeFromRanking === "boolean" ? body.excludeFromRanking : undefined;
      const session = revealArenaV2Session(store, arenaRevealParams.id, { excludeFromRanking });
      return { handled: true, status: 200, payload: { ok: true, session } };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const status = msg.includes("not found") ? 404 : 400;
      return { handled: true, status, payload: { ok: false, error: msg } };
    }
  }

  const arenaRankingExclusionParams =
    method === "POST" || method === "PATCH"
      ? matchPath(pathname, "/api/arena/sessions/:id/ranking-exclusion")
      : null;
  if (arenaRankingExclusionParams?.id) {
    try {
      const session = setArenaV2SessionRankingExclusion(
        store,
        arenaRankingExclusionParams.id,
        body.excludeFromRanking === true,
      );
      return { handled: true, status: 200, payload: { ok: true, session } };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const status = msg.includes("not found") ? 404 : 400;
      return { handled: true, status, payload: { ok: false, error: msg } };
    }
  }

  const arenaAbandonParams = method === "POST" ? matchPath(pathname, "/api/arena/sessions/:id/abandon") : null;
  if (arenaAbandonParams?.id) {
    const deleted = deleteArenaV2Session(store.dataDir, arenaAbandonParams.id, store);
    return { handled: true, status: 200, payload: { ok: true, id: arenaAbandonParams.id, abandoned: deleted } };
  }

  const delArenaSessionParams = method === "DELETE" ? matchPath(pathname, "/api/arena/sessions/:id") : null;
  if (delArenaSessionParams?.id) {
    const deleted = deleteArenaV2Session(store.dataDir, delArenaSessionParams.id, store);
    if (!deleted) {
      return {
        handled: true,
        status: 404,
        payload: { ok: false, error: `Arena session not found: ${delArenaSessionParams.id}` },
      };
    }
    return { handled: true, status: 200, payload: { ok: true, id: delArenaSessionParams.id } };
  }

  if (method === "POST" && pathname === "/api/media/generate-frame") {
    try {
      const frame = await generateStoryboardFrame({
        prompt: typeof body.prompt === "string" ? body.prompt : "",
        style: typeof body.style === "string" ? body.style : undefined,
        aspect: typeof body.aspect === "string" ? body.aspect : undefined,
        characterName: typeof body.characterName === "string" ? body.characterName : undefined,
        useLiveProvider: body.useLiveProvider === true,
      });
      return { handled: true, status: 200, payload: frame };
    } catch (err) {
      const status = err instanceof MediaDirectorError ? err.statusCode : 500;
      const msg = err instanceof Error ? err.message : String(err);
      return { handled: true, status, payload: { ok: false, error: msg } };
    }
  }

  if (method === "POST" && pathname === "/api/media/render-video") {
    try {
      const scenes = Array.isArray(body.scenes) ? (body.scenes as StoryboardSceneInput[]) : [];
      const rendered = await renderStoryboardToMp4(store.dataDir, {
        title: typeof body.title === "string" ? body.title : undefined,
        width: typeof body.width === "number" ? body.width : undefined,
        height: typeof body.height === "number" ? body.height : undefined,
        fps: typeof body.fps === "number" ? body.fps : undefined,
        scenes,
      });
      return { handled: true, status: 200, payload: rendered };
    } catch (err) {
      const status = err instanceof MediaDirectorError ? err.statusCode : 500;
      const msg = err instanceof Error ? err.message : String(err);
      return { handled: true, status, payload: { ok: false, error: msg } };
    }
  }

  if (method === "POST" && pathname === "/api/media/generate") {
    const rawKind = typeof body.kind === "string" ? body.kind.trim().toLowerCase() : "image";
    if (rawKind !== "image" && rawKind !== "video") {
      return { handled: true, status: 400, payload: { ok: false, error: `Unsupported media kind: ${rawKind}` } };
    }
    const prompt = typeof body.prompt === "string" ? body.prompt.trim() : "";
    if (!prompt) {
      return { handled: true, status: 400, payload: { ok: false, error: "prompt 不能为空" } };
    }
    const mediaMod = await loadMediaGenModuleSafe();
    const genFn = rawKind === "video" ? mediaMod?.generateVideo : mediaMod?.generateImage;
    if (!genFn) {
      return {
        handled: true,
        status: 501,
        payload: { ok: false, error: "Media generation module (media-gen.ts) is not available" },
      };
    }
    try {
      const provider =
        typeof body.provider === "string" && body.provider.trim()
          ? body.provider.trim()
          : typeof body.engine === "string" && body.engine.trim()
            ? body.engine.trim()
            : undefined;
      const model = typeof body.model === "string" && body.model.trim() ? body.model.trim() : undefined;
      const size = typeof body.size === "string" && body.size.trim() ? body.size.trim() : undefined;
      const durationSec = typeof body.durationSec === "number" && Number.isFinite(body.durationSec) ? body.durationSec : undefined;
      const payloadInput = {
        ...body,
        kind: rawKind,
        prompt,
        ...(provider ? { provider } : {}),
        ...(model ? { model } : {}),
        ...(size ? { size } : {}),
        ...(durationSec !== undefined ? { durationSec } : {}),
        dataDir: store.dataDir,
      };
      const res = genFn.length >= 2 ? await genFn(store.dataDir, payloadInput) : await genFn(payloadInput);
      if (res && typeof res === "object") {
        const rec = res as Record<string, unknown>;
        const ok = rec.ok !== false;
        return { handled: true, status: ok ? 200 : 400, payload: "ok" in rec ? rec : { ok: true, ...rec } };
      }
      return { handled: true, status: 200, payload: { ok: true, result: res } };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return { handled: true, status: 500, payload: { ok: false, error: msg } };
    }
  }

  if (method === "POST" && pathname === "/api/internal/collab/post-to-room") {
    const fromBotId = typeof body.fromBotId === "string" ? body.fromBotId.trim() : "";
    const roomIdOrName = typeof body.roomIdOrName === "string" ? body.roomIdOrName.trim() : "";
    const message = typeof body.message === "string" ? body.message.trim() : "";
    if (!roomIdOrName || !message) {
      return { handled: true, status: 400, payload: { ok: false, error: "roomIdOrName 和 message 不能为空" } };
    }

    const snap = store.getSnapshot();
    const fromBot = snap.bots.find(
      (b) => b.id === fromBotId || b.name.trim().toLowerCase() === fromBotId.toLowerCase(),
    );
    const needle = roomIdOrName.toLowerCase();
    const targetGroup = snap.groups.find(
      (g) =>
        g.id === roomIdOrName ||
        g.threadId === roomIdOrName ||
        g.name.trim().toLowerCase() === needle,
    );
    if (!targetGroup) {
      return { handled: true, status: 404, payload: { ok: false, error: `未找到目标群聊: ${roomIdOrName}` } };
    }

    if (fromBot) {
      const target = body.target === "front" || body.target === "worker" ? body.target : undefined;
      const dispatchRes = dispatchBotToThread(store, {
        fromBotId: fromBot.id,
        targetGroupId: targetGroup.id,
        text: message,
        workMode: "chat",
        ...(target ? { target } : {}),
      });
      if (dispatchRes.ok) {
        return { handled: true, status: 200, payload: dispatchRes };
      }
      // Allow internal collab posting even if bot is not yet listed in group.memberBotIds
      const now = Date.now();
      const posted = store.mutate("collab_posted_to_room", (draft, helpers) => {
        const msg: Message = {
          id: makeId("msg"),
          threadId: targetGroup.threadId,
          role: "bot",
          senderBotId: fromBot.id,
          senderName: fromBot.name,
          kind: "text",
          text: message,
          createdAt: now,
        };
        (draft.messagesByThread[targetGroup.threadId] ??= []).push(msg);
        const thread = draft.threads.find((t) => t.id === targetGroup.threadId);
        if (thread) {
          thread.hidden = false;
          thread.lastMessagePreview = message.slice(0, 120);
          thread.lastMessageAt = now;
        }
        helpers.emitMessage(msg);
        return msg;
      });
      return {
        handled: true,
        status: 200,
        payload: {
          ok: true,
          threadId: targetGroup.threadId,
          groupId: targetGroup.id,
          groupName: targetGroup.name,
          message: posted,
        },
      };
    }

    return { handled: true, status: 404, payload: { ok: false, error: `未找到发送者 Bot: ${fromBotId}` } };
  }

  if (method === "POST" && pathname === "/api/internal/collab/propose-plan") {
    const threadId = typeof body.threadId === "string" ? body.threadId.trim() : "";
    const botId = typeof body.botId === "string" ? body.botId.trim() : "";
    const title = typeof body.title === "string" && body.title.trim() ? body.title.trim() : "执行方案确认";
    const summary = typeof body.summary === "string" && body.summary.trim() ? body.summary.trim() : title;
    const steps = Array.isArray(body.steps)
      ? body.steps.map((s) => String(s ?? "").trim()).filter(Boolean)
      : [];
    const dispatches = Array.isArray(body.dispatches)
      ? body.dispatches
          .filter((d): d is Record<string, unknown> => Boolean(d && typeof d === "object"))
          .map((d) => ({
            botName: String(d.botName ?? "").trim(),
            ...(typeof d.model === "string" && d.model.trim() ? { model: d.model.trim() } : {}),
            task: String(d.task ?? "").trim(),
          }))
          .filter((d) => d.botName && d.task)
      : undefined;

    if (!threadId) {
      return { handled: true, status: 400, payload: { ok: false, error: "threadId 不能为空" } };
    }

    const created = store.mutate("execution_plan_proposed", (snap, helpers) => {
      const bot =
        snap.bots.find((b) => b.id === botId || b.name.trim().toLowerCase() === botId.toLowerCase()) ??
        snap.bots[0];
      if (!bot) throw new Error(`Bot not found: ${botId}`);

      const threadMsgs = snap.messagesByThread[threadId] ?? [];
      let requesterUserId: string | null = snap.me.id;
      let requesterName: string | null = snap.me.name || null;
      for (let i = threadMsgs.length - 1; i >= 0; i -= 1) {
        const m = threadMsgs[i];
        if (m && m.role === "user") {
          requesterUserId = m.senderUserId ?? snap.me.id;
          requesterName = m.senderName || (requesterUserId === snap.me.id ? snap.me.name : null) || null;
          break;
        }
      }

      const cardRes = createActionCardAndNeedsYou(snap, helpers, {
        threadId,
        bot,
        kind: "execution_plan",
        surface: "file_share",
        targetName: title,
        actionSummary: summary,
        approvalScope: "business",
        requesterUserId,
        requesterName,
      });
      if (steps.length > 0) {
        cardRes.card.planSteps = steps;
      }
      if (dispatches && dispatches.length > 0) {
        cardRes.card.planDispatches = dispatches;
      }
      const now = Date.now();
      const updatedTaskCardMessages: Message[] = [];
      for (const tl of snap.taskLines ?? []) {
        if (tl.threadId === threadId && tl.status === "running") {
          tl.status = "waiting_user";
          if (tl.liveTaskCard) {
            tl.liveTaskCard.phase = "awaiting_approval";
            tl.liveTaskCard.approvalRequired = true;
            tl.liveTaskCard.updatedAt = now;
            const tCardMsg = (snap.messagesByThread[threadId] ?? []).find(
              (m) => m.kind === "task_card" && m.liveTaskCard?.taskLineId === tl.id,
            );
            if (tCardMsg) {
              tCardMsg.liveTaskCard = structuredClone(tl.liveTaskCard);
              updatedTaskCardMessages.push(structuredClone(tCardMsg));
            }
          }
          tl.updatedAt = now;
        }
      }
      return {
        ok: true,
        actionCard: cardRes.card,
        message: cardRes.message,
        needsYou: cardRes.needsYou,
        botId: bot.id,
        updatedTaskCardMessages,
      };
    });

    pushMessageToP2pIfRegistered(store, threadId, created.message);
    for (const tcMsg of created.updatedTaskCardMessages) {
      pushMessageToP2pIfRegistered(store, threadId, tcMsg);
    }

    notifyAssignmentOutcome(store, {
      targetThreadId: threadId,
      botId: created.botId,
      status: "waiting_user",
      summary: `等待用户确认执行方案：${title}`,
    });

    return {
      handled: true,
      status: 200,
      payload: {
        ok: true,
        actionCard: created.actionCard,
        message: created.message,
        needsYou: created.needsYou,
      },
    };
  }

  if (method === "POST" && pathname === "/api/internal/wakeups") {
    const created = createWakeup(store, {
      threadId: typeof body.threadId === "string" ? body.threadId : "",
      subscriberBotId: typeof body.subscriberBotId === "string" ? body.subscriberBotId : (typeof body.botId === "string" ? body.botId : ""),
      triggerKind: body.triggerKind as Parameters<typeof createWakeup>[1]["triggerKind"],
      targetBotId: typeof body.targetBotId === "string" ? body.targetBotId : null,
      targetProcessId: typeof body.targetProcessId === "string" ? body.targetProcessId : null,
      targetFilePath: typeof body.targetFilePath === "string" ? body.targetFilePath : null,
      triggerAt: typeof body.triggerAt === "number" ? body.triggerAt : null,
      delaySeconds: typeof body.delaySeconds === "number" ? body.delaySeconds : null,
      instruction: typeof body.instruction === "string" ? body.instruction : "",
      createdBy: body.createdBy === "user" ? "user" : "bot",
      cardMessageId: typeof body.cardMessageId === "string" ? body.cardMessageId : null,
    });
    return {
      handled: true,
      status: created.ok ? 200 : 400,
      payload: created,
    };
  }

  if (method === "POST" && pathname === "/api/internal/memory/save") {
    const res = savePersistentMemory(store, {
      scope: body.scope as SaveMemoryScope,
      content: typeof body.content === "string" ? body.content : "",
      action: body.action === "replace" ? ("replace" as SaveMemoryAction) : "append",
      botId: typeof body.botId === "string" ? body.botId : undefined,
    });
    return {
      handled: true,
      status: res.ok ? 200 : 400,
      payload: res,
    };
  }

  const patchWorkflowParams = method === "PATCH" ? matchPath(pathname, "/api/workflows/:id") : null;
  if (patchWorkflowParams?.id) {
    const wfId = patchWorkflowParams.id;
    const updated = store.mutate("workflow_patched", (snap) => {
      const wf = (snap.workflows ?? []).find((w) => w.id === wfId);
      if (!wf) return null;
      if (typeof body.name === "string" && body.name.trim()) wf.name = body.name.trim();
      if (typeof body.description === "string") wf.description = body.description;
      if ("groupId" in body) {
        wf.groupId = typeof body.groupId === "string" && body.groupId.trim() ? body.groupId.trim() : null;
      }
      if (typeof body.requirePlanApproval === "boolean") {
        wf.requirePlanApproval = body.requirePlanApproval;
      }
      wf.updatedAt = Date.now();
      return wf;
    });
    if (!updated) {
      return { handled: true, status: 404, payload: { ok: false, error: `Workflow not found: ${wfId}` } };
    }
    return { handled: true, status: 200, payload: { ok: true, workflow: updated } };
  }

  const patchCoreWfParams = method === "PATCH" ? matchPath(pathname, "/api/core-workflows/:id") : null;
  if (patchCoreWfParams?.id) {
    const rhythmId = patchCoreWfParams.id;
    const updated = store.mutate("core_workflow_patched", (snap) => {
      const rhythm = (snap.coreWorkflows ?? []).find((r) => r.id === rhythmId);
      if (!rhythm) return null;
      if (typeof body.name === "string" && body.name.trim()) rhythm.name = body.name.trim();
      if (typeof body.description === "string") rhythm.description = body.description;
      if (typeof body.workMode === "string" && body.workMode.trim()) {
        rhythm.workMode = body.workMode.trim() as typeof rhythm.workMode;
      }
      if (body.specSplit === "auto" || body.specSplit === "off" || body.specSplit === "on") {
        rhythm.specSplit = body.specSplit;
      }
      if (
        body.designFirst === "auto" ||
        body.designFirst === "off" ||
        body.designFirst === "self_design" ||
        body.designFirst === "align_first"
      ) {
        rhythm.designFirst = body.designFirst;
      }
      if (rhythm.workMode === "self_claim") {
        rhythm.specSplit = "on";
      }
      if (body.approvalMode === "auto" || body.approvalMode === "off" || body.approvalMode === "on") {
        rhythm.approvalMode = body.approvalMode;
      }
      if (typeof body.modelTier === "string" && body.modelTier.trim()) {
        rhythm.modelTier = body.modelTier.trim() as typeof rhythm.modelTier;
      }
      if (typeof body.effortLevel === "string" && body.effortLevel.trim()) {
        rhythm.effortLevel = body.effortLevel.trim() as typeof rhythm.effortLevel;
        rhythm.defaultEffort = rhythm.effortLevel!;
      } else if (typeof body.defaultEffort === "string" && body.defaultEffort.trim()) {
        rhythm.defaultEffort = body.defaultEffort.trim() as typeof rhythm.defaultEffort;
      }
      if (typeof body.dispatchStrategy === "string" && body.dispatchStrategy.trim()) {
        rhythm.dispatchStrategy = body.dispatchStrategy.trim() as typeof rhythm.dispatchStrategy;
      }
      if (typeof body.execution === "string" && body.execution.trim()) {
        rhythm.execution = body.execution.trim() as typeof rhythm.execution;
      }
      if (typeof body.verification === "string" && body.verification.trim()) {
        rhythm.verification = body.verification.trim() as typeof rhythm.verification;
      }
      if (typeof body.verifierModel === "string") {
        rhythm.verifierModel = body.verifierModel.trim() || "auto";
      }
      if (typeof body.requirePlanApproval === "boolean") {
        rhythm.requirePlanApproval = body.requirePlanApproval;
      }
      rhythm.updatedAt = Date.now();
      return rhythm;
    });
    if (!updated) {
      return { handled: true, status: 404, payload: { ok: false, error: `Core workflow not found: ${rhythmId}` } };
    }
    return { handled: true, status: 200, payload: { ok: true, coreWorkflow: updated } };
  }

  if (method === "POST" && pathname === "/api/internal/collab/manage-heartbeat") {
    const res = manageAssistantHeartbeat(store, store.dataDir, body as ManageHeartbeatInput);
    return {
      handled: true,
      status: res.ok ? 200 : 400,
      payload: res,
    };
  }

  if (method === "POST" && pathname === "/api/internal/collab/miniapp-dom") {
    const snap = store.getSnapshot();
    const rawAction = typeof body.action === "string" ? body.action.trim() : "read_page";
    const allowedActions = new Set<MiniAppDomAction>(["read_page", "click", "type", "navigate", "eval"]);
    if (!allowedActions.has(rawAction as MiniAppDomAction)) {
      return {
        handled: true,
        status: 400,
        payload: { ok: false, error: `不支持的 miniapp_action 操作: ${rawAction}` },
      };
    }
    const action = rawAction as MiniAppDomAction;
    const threadIdArg = typeof body.threadId === "string" && body.threadId.trim() ? body.threadId.trim() : null;
    const explicitAppId =
      (typeof body.appId === "string" && body.appId.trim()) ||
      (typeof body.miniAppId === "string" && body.miniAppId.trim()) ||
      "";

    const roomGroup = threadIdArg
      ? snap.groups.find((g) => g.threadId === threadIdArg || g.id === threadIdArg)
      : undefined;
    const activeScreenAppId =
      roomGroup?.sharedScreen?.activeKind === "miniapp" && roomGroup.sharedScreen.miniAppId
        ? roomGroup.sharedScreen.miniAppId
        : roomGroup?.sharedScreen?.miniAppId || "";

    const targetApp =
      (explicitAppId ? snap.miniApps.find((a) => a.id === explicitAppId || a.name === explicitAppId) : undefined) ??
      (activeScreenAppId ? snap.miniApps.find((a) => a.id === activeScreenAppId) : undefined) ??
      snap.miniApps[0];

    if (!targetApp) {
      return {
        handled: true,
        status: 404,
        payload: { ok: false, error: "未找到可用的小程序（请先在房间打开小程序或指定 appId）" },
      };
    }

    const defaultTimeout =
      process.env.THREE_PACE_TEST_MODE === "1"
        ? 500
        : action === "read_page"
          ? 4000
          : 10000;
    const timeoutMs =
      typeof body.timeoutMs === "number" && Number.isFinite(body.timeoutMs)
        ? Math.max(500, Math.min(30000, Math.round(body.timeoutMs)))
        : defaultTimeout;

    if (threadIdArg && roomGroup) {
      const needsAutoOpen =
        roomGroup.sharedScreen?.activeKind !== "miniapp" ||
        roomGroup.sharedScreen?.miniAppId !== targetApp.id;
      if (needsAutoOpen) {
        store.mutate("shared_screen_auto_open", (draft) => {
          const grp = draft.groups.find((g) => g.id === roomGroup.id);
          if (!grp) return;
          grp.sharedScreen = {
            ...(grp.sharedScreen ?? {}),
            activeKind: "miniapp",
            miniAppId: targetApp.id,
            openedBy: typeof body.botName === "string" && body.botName.trim() ? body.botName.trim() : "AI",
            updatedAt: Date.now(),
          };
        });
      }
    }

    const domRes = await dispatchMiniAppDomCommand(
      store,
      targetApp.id,
      {
        action,
        selector: typeof body.selector === "string" ? body.selector : undefined,
        text: typeof body.text === "string" ? body.text : undefined,
        url: typeof body.url === "string" ? body.url : undefined,
        script: typeof body.script === "string" ? body.script : undefined,
      },
      timeoutMs,
    );

    if (action === "read_page") {
      const stateData = targetApp.stateData ?? {};
      const rawHtml = typeof targetApp.htmlContent === "string" ? targetApp.htmlContent : "";
      const fallbackText = rawHtml
        ? rawHtml
            .replace(/<script[\s\S]*?<\/script>/gi, " ")
            .replace(/<style[\s\S]*?<\/style>/gi, " ")
            .replace(/<[^>]+>/g, " ")
            .replace(/\s+/g, " ")
            .trim()
            .slice(0, 4000)
        : "";
      return {
        handled: true,
        status: 200,
        payload: {
          ok: true,
          appId: targetApp.id,
          miniAppId: targetApp.id,
          name: targetApp.name,
          url: targetApp.url,
          stateData,
          requestId: domRes.requestId,
          ...(domRes.ok
            ? { dom: domRes.result ?? null, source: "webview_dom" }
            : {
                dom: null,
                domTimedOut: Boolean(domRes.timedOut),
                fallbackText,
                source: "state_and_html_fallback",
              }),
        },
      };
    }

    return {
      handled: true,
      status: 200,
      payload: {
        ok: domRes.ok || Boolean(domRes.timedOut),
        dispatched: true,
        appId: targetApp.id,
        miniAppId: targetApp.id,
        name: targetApp.name,
        action,
        requestId: domRes.requestId,
        ...(domRes.result !== undefined ? { result: domRes.result } : {}),
        ...(domRes.timedOut ? { domTimedOut: true, note: "DOM 命令已通过 mini_app_dom_cmd SSE 频道下发" } : {}),
        ...(domRes.error && !domRes.timedOut ? { error: domRes.error } : {}),
      },
    };
  }

  if (method === "PATCH" && pathname === "/api/assistant/heartbeat") {
    const patch: Partial<ExtendedAssistantHeartbeatConfig> = {};
    if (typeof body.enabled === "boolean") patch.enabled = body.enabled;
    if (
      body.proactiveMode === "reactive" ||
      body.proactiveMode === "balanced" ||
      body.proactiveMode === "active"
    ) {
      patch.proactiveMode = body.proactiveMode;
    }
    if (typeof body.toneStyle === "string") {
      patch.toneStyle = body.toneStyle;
    }
    if (typeof body.intervalMinutes === "number" && Number.isFinite(body.intervalMinutes)) {
      patch.intervalMinutes = body.intervalMinutes;
    }
    if ("quietHoursStart" in body) {
      patch.quietHoursStart =
        body.quietHoursStart === null
          ? null
          : typeof body.quietHoursStart === "string"
            ? body.quietHoursStart
            : undefined;
    }
    if ("quietHoursEnd" in body) {
      patch.quietHoursEnd =
        body.quietHoursEnd === null
          ? null
          : typeof body.quietHoursEnd === "string"
            ? body.quietHoursEnd
            : undefined;
    }
    if (Array.isArray(body.includeRules)) {
      patch.includeRules = body.includeRules.filter((x): x is string => typeof x === "string");
    }
    if (Array.isArray(body.excludeRules)) {
      patch.excludeRules = body.excludeRules.filter((x): x is string => typeof x === "string");
    }
    if (Array.isArray(body.dailyBriefingTimes)) {
      patch.dailyBriefingTimes = body.dailyBriefingTimes.filter((x): x is string => typeof x === "string");
    }
    if (Array.isArray(body.customChecks)) {
      patch.customChecks = body.customChecks as HeartbeatCustomCheck[];
    }
    const config = saveAssistantHeartbeatConfig(store.dataDir, patch);
    store.mutate("assistant_heartbeat_updated", (snap) => {
      snap.assistantHeartbeat = config;
    });
    return { handled: true, status: 200, payload: { ok: true, config } };
  }

  if (method === "POST" && pathname === "/api/assistant/heartbeat/test-briefing") {
    const res = sendAssistantTestBriefing(store, store.dataDir);
    if (!res.ok) {
      return { handled: true, status: 404, payload: { ok: false, error: res.error || res.summary } };
    }
    return {
      handled: true,
      status: 200,
      payload: { ok: true, messageId: res.messageId, threadId: res.threadId, summary: res.summary },
    };
  }

  if (method === "POST" && pathname === "/api/share/ingest-files") {
    const threadId = typeof body.threadId === "string" ? body.threadId.trim() : "";
    if (!threadId) {
      return { handled: true, status: 400, payload: { ok: false, error: "threadId is required" } };
    }
    const threadExists = store.getSnapshot().threads.some((t) => t.id === threadId);
    if (!threadExists) {
      return { handled: true, status: 404, payload: { ok: false, error: `Thread not found: ${threadId}` } };
    }

    const rawPaths = Array.isArray(body.filePaths)
      ? body.filePaths.filter((p): p is string => typeof p === "string" && p.trim().length > 0).map((p) => p.trim())
      : [];
    const textPart = typeof body.text === "string" ? body.text.trim() : "";
    const urlPart = typeof body.url === "string" ? body.url.trim() : "";

    const MAX_SHARE_FILES = 20;
    const MAX_SHARE_FILE_BYTES = 100 * 1024 * 1024; // 100 MB per file

    if (rawPaths.length === 0 && !textPart && !urlPart) {
      return {
        handled: true,
        status: 400,
        payload: { ok: false, error: "At least one of filePaths, text, or url is required" },
      };
    }

    if (rawPaths.length > MAX_SHARE_FILES) {
      return {
        handled: true,
        status: 400,
        payload: { ok: false, error: `Too many files: maximum ${MAX_SHARE_FILES} files allowed per share` },
      };
    }

    const validatedPaths: string[] = [];
    for (const rawPath of rawPaths) {
      const expanded = rawPath.startsWith("~/") ? path.join(os.homedir(), rawPath.slice(2)) : rawPath;
      const resolved = path.resolve(expanded);
      if (isProtectedSharePath(resolved, store.dataDir)) {
        return {
          handled: true,
          status: 403,
          payload: { ok: false, error: `Protected path is not allowed for sharing: ${rawPath}` },
        };
      }
      if (!fs.existsSync(resolved)) {
        return {
          handled: true,
          status: 400,
          payload: { ok: false, error: `File does not exist: ${rawPath}` },
        };
      }
      let realPath: string;
      try {
        realPath = fs.realpathSync(resolved);
      } catch {
        return {
          handled: true,
          status: 403,
          payload: { ok: false, error: `Unable to resolve real path for sharing: ${rawPath}` },
        };
      }
      if (isProtectedSharePath(realPath, store.dataDir)) {
        return {
          handled: true,
          status: 403,
          payload: { ok: false, error: `Protected symlink target is not allowed for sharing: ${rawPath}` },
        };
      }
      const stat = fs.statSync(realPath);
      if (!stat.isFile()) {
        return {
          handled: true,
          status: 400,
          payload: { ok: false, error: `Path is not a regular file: ${rawPath}` },
        };
      }
      if (stat.size > MAX_SHARE_FILE_BYTES) {
        return {
          handled: true,
          status: 413,
          payload: { ok: false, error: `File exceeds maximum allowed size of 100 MB: ${rawPath}` },
        };
      }
      validatedPaths.push(realPath);
    }

    const attachments: ChatAttachment[] = [];
    for (const filePath of validatedPaths) {
      const saved = saveUploadedAttachment(store, {
        name: path.basename(filePath),
        sourcePath: filePath,
      });
      attachments.push(saved.attachment);
    }

    let messageText = textPart;
    if (urlPart) {
      if (!messageText) {
        messageText = urlPart;
      } else if (!messageText.includes(urlPart)) {
        messageText = `${messageText}\n${urlPart}`;
      }
    }

    const posted = postThreadMessage(store, threadId, {
      text: messageText,
      ...(attachments.length > 0 ? { attachments } : {}),
    });
    const postedMsg =
      ("userMessage" in posted ? posted.userMessage : null) ??
      ("message" in posted ? posted.message : null);
    return {
      handled: true,
      status: 200,
      payload: {
        ok: true,
        message: postedMsg,
        messageId: postedMsg?.id ?? null,
        uploadedCount: attachments.length,
        ingestedCount: attachments.length,
        attachments,
      },
    };
  }

  if (method === "POST" && pathname === "/api/assistant/heartbeat/run") {
    const result = await runAssistantHeartbeatOnce(store, store.dataDir, { force: true });
    return {
      handled: true,
      status: 200,
      payload: {
        ok: true,
        config: result.config,
        createdCount: result.createdCount,
        summary: result.summary,
      },
    };
  }

  const inboxFeedbackParams = method === "POST" ? matchPath(pathname, "/api/inbox/:id/feedback") : null;
  if (inboxFeedbackParams?.id) {
    const rawFeedback = typeof body.feedback === "string" ? body.feedback.trim().toLowerCase() : "";
    if (rawFeedback !== "always" && rawFeedback !== "less") {
      return {
        handled: true,
        status: 400,
        payload: { ok: false, error: 'feedback 必须为 "always" 或 "less"' },
      };
    }
    const feedback: "always" | "less" = rawFeedback;
    const itemId = inboxFeedbackParams.id;
    const existing = (store.getSnapshot().inbox ?? []).find((item) => item.id === itemId);
    if (!existing) {
      return { handled: true, status: 404, payload: { ok: false, error: `Inbox item not found: ${itemId}` } };
    }

    const explicitRule = typeof body.ruleText === "string" && body.ruleText.trim() ? body.ruleText.trim() : "";
    const derivedRule =
      explicitRule ||
      (() => {
        const sender = (existing.fromName ?? "").trim();
        const title = (existing.title ?? "").trim();
        if (sender && title && !title.toLowerCase().includes(sender.toLowerCase())) {
          return `${sender} · ${title}`.slice(0, 60);
        }
        return (title || sender || existing.body || itemId).slice(0, 60);
      })();

    const normalizeMatchKey = (v: unknown): string =>
      typeof v === "string" ? v.trim().replace(/\s+/g, " ").toLowerCase() : "";
    const targetFromKey = normalizeMatchKey(existing.fromName);
    const targetTitleKey = normalizeMatchKey(existing.title);

    const config = addHeartbeatFeedbackRule(store.dataDir, feedback, derivedRule);
    let mutedRoutineId: string | null = null;
    if (existing.kind === "script_routine_alert" && feedback === "less") {
      const routineId =
        typeof existing.metadata?.routineId === "string" ? existing.metadata.routineId.trim() : "";
      if (routineId) {
        const patched = patchScriptRoutine(store, routineId, { muted: true });
        if (patched.ok) {
          mutedRoutineId = routineId;
        }
      }
    }
    const mutateResult = store.mutate<{ item: InboxItem; affectedCount: number } | null>(
      "inbox_item_feedback",
      (snap) => {
        const inbox = (snap.inbox ??= []);
        const target = inbox.find((item) => item.id === itemId);
        if (!target) return null;
        const normalizedTarget = normalizeInboxItemBucket(target);
        Object.assign(target, normalizedTarget, {
          feedback,
          ...(feedback === "less" ? { read: true } : {}),
        });
        let affectedCount = 1;
        if (feedback === "less" && (targetFromKey || targetTitleKey)) {
          for (const item of inbox) {
            if (!item || item.id === itemId) continue;
            const normalizedItem = normalizeInboxItemBucket(item);
            if (normalizedItem.bucket !== normalizedTarget.bucket) continue;
            if (normalizedItem.status === "pending") continue;
            const itemFromKey = normalizeMatchKey(normalizedItem.fromName);
            const itemTitleKey = normalizeMatchKey(normalizedItem.title);
            const matchesFrom = Boolean(targetFromKey && itemFromKey && itemFromKey === targetFromKey);
            const matchesTitle = Boolean(targetTitleKey && itemTitleKey && itemTitleKey === targetTitleKey);
            if (matchesFrom || matchesTitle) {
              Object.assign(item, normalizedItem, { feedback: "less" as const, read: true });
              affectedCount += 1;
            }
          }
        }
        snap.assistantHeartbeat = config;
        return { item: { ...target }, affectedCount };
      },
    );

    if (!mutateResult) {
      return { handled: true, status: 404, payload: { ok: false, error: `Inbox item not found: ${itemId}` } };
    }
    return {
      handled: true,
      status: 200,
      payload: {
        ok: true,
        item: mutateResult.item,
        affectedCount: mutateResult.affectedCount,
        config,
        ruleText: derivedRule,
        ...(mutedRoutineId ? { mutedRoutineId } : {}),
      },
    };
  }

  const inboxReplyParams = method === "POST" ? matchPath(pathname, "/api/inbox/:id/reply") : null;
  if (inboxReplyParams?.id) {
    const instruction = typeof body.instruction === "string" ? body.instruction.trim() : "";
    if (!instruction) {
      return {
        handled: true,
        status: 400,
        payload: { ok: false, error: "instruction is required" },
      };
    }
    const itemId = inboxReplyParams.id;
    const snap = store.getSnapshot();
    const existing = (snap.inbox ?? []).find((item) => item.id === itemId);
    if (!existing) {
      return {
        handled: true,
        status: 404,
        payload: { ok: false, error: `Inbox item not found: ${itemId}` },
      };
    }

    const assistantBot =
      (snap.me.assistantBotId ? snap.bots.find((b) => b.id === snap.me.assistantBotId) : null) ??
      snap.bots.find((b) => !b.isRemoteFriendBot) ??
      snap.bots[0] ??
      null;
    if (!assistantBot) {
      return {
        handled: true,
        status: 400,
        payload: { ok: false, error: "No assistant bot available" },
      };
    }

    const threadId = assistantBot.dmThreadId || `thr_bot_${assistantBot.id}`;
    if (!snap.threads.some((t) => t.id === threadId)) {
      const now = Date.now();
      store.mutate("ensure_assistant_dm_thread", (draft) => {
        if (!draft.threads.some((t) => t.id === threadId)) {
          draft.threads.unshift({
            id: threadId,
            kind: "bot_dm",
            targetId: assistantBot.id,
            title: assistantBot.name,
            pinned: false,
            hidden: false,
            unreadCount: 0,
            lastMessagePreview: "",
            lastMessageAt: now,
          });
        }
        draft.messagesByThread[threadId] ??= [];
      });
    }

    const meta = (existing.metadata && typeof existing.metadata === "object" ? existing.metadata : {}) as Record<
      string,
      unknown
    >;
    const fromName = (existing.fromName ?? "").trim() || "未知发件人";
    const subject = (existing.title ?? "").trim() || "（无主题）";
    const excerpt = ((existing.body || existing.summary || "") as string).replace(/\s+/g, " ").trim().slice(0, 600);
    const sourceChannel = existing.sourceChannel ?? "gmail";
    const emailThreadId =
      typeof meta.emailThreadId === "string" && meta.emailThreadId.trim() ? meta.emailThreadId.trim() : "";
    const angleEmailMatch = fromName.match(/<([a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,})>/i);
    const bareEmailMatch = fromName.match(/\b([a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,})\b/i);
    const senderEmail =
      (typeof meta.senderEmail === "string" && meta.senderEmail.trim() ? meta.senderEmail.trim() : "") ||
      angleEmailMatch?.[1] ||
      bareEmailMatch?.[1] ||
      "";

    const replyPrompt = [
      `请帮我回复以下邮件（来源：${sourceChannel}）：`,
      `- 发件人：${fromName}${senderEmail && !fromName.toLowerCase().includes(senderEmail.toLowerCase()) ? ` <${senderEmail}>` : ""}`,
      `- 主题：${subject}`,
      ...(emailThreadId ? [`- 原邮件 Thread ID：${emailThreadId}`] : []),
      ...(excerpt ? [`- 邮件摘要：${excerpt}`] : []),
      "",
      `我的回复指示：${instruction}`,
      "",
      "请在原邮件线程内（带 replyToThreadId，如有）按对应品牌署名起草正式回复，并调用 request_email_send_card 生成邮件发送确认卡（email_send_confirm）供我确认后再发送，严禁未经确认直接外发。",
    ].join("\n");

    postThreadMessage(store, threadId, {
      text: replyPrompt,
      targetBotId: assistantBot.id,
    });

    return {
      handled: true,
      status: 200,
      payload: {
        ok: true,
        threadId,
        botId: assistantBot.id,
      },
    };
  }

  if (method === "POST" && pathname === "/api/emails/search") {
    const query = typeof body.query === "string" ? body.query.trim() : "";
    const maxResultsRaw = typeof body.maxResults === "number" ? body.maxResults : 10;
    const maxResults = Math.max(1, Math.min(25, Math.floor(maxResultsRaw || 10)));
    const preferredAccountId =
      typeof body.accountId === "string" && body.accountId.trim() ? body.accountId.trim() : undefined;

    const status = await Promise.race([
      getComposioStatus(store),
      new Promise<null>((resolve) => {
        const t = setTimeout(() => resolve(null), CARD_GMAIL_TIMEOUT_MS);
        t.unref?.();
      }),
    ]);
    const gmailApp = status?.configured ? status.apps.find((a) => a.slug === "gmail" && a.connected) : undefined;
    const outlookApp = status?.configured ? status.apps.find((a) => a.slug === "outlook" && a.connected) : undefined;
    if (!gmailApp && !outlookApp) {
      return {
        handled: true,
        status: 400,
        payload: { ok: false, error: "未连接邮箱账号（请先在插件/集成中连接 Gmail 或 Outlook）" },
      };
    }

    const extractHeaderVal = (headers: unknown, name: string): string => {
      if (!Array.isArray(headers)) return "";
      const lower = name.toLowerCase();
      for (const h of headers) {
        if (!h || typeof h !== "object") continue;
        const rec = h as Record<string, unknown>;
        if (typeof rec.name === "string" && rec.name.toLowerCase() === lower && typeof rec.value === "string") {
          return rec.value.trim();
        }
      }
      return "";
    };

    const unwrapMessages = (payload: unknown): Array<Record<string, unknown>> => {
      if (!payload) return [];
      if (Array.isArray(payload)) {
        return payload.filter((x): x is Record<string, unknown> => Boolean(x && typeof x === "object"));
      }
      if (typeof payload === "string") {
        const trimmed = payload.trim();
        if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
          try {
            return unwrapMessages(JSON.parse(trimmed));
          } catch {
            return [];
          }
        }
        return [];
      }
      if (typeof payload !== "object") return [];
      const obj = payload as Record<string, unknown>;
      if (Array.isArray(obj.messages)) return unwrapMessages(obj.messages);
      if (Array.isArray(obj.emails)) return unwrapMessages(obj.emails);
      if (Array.isArray(obj.items)) return unwrapMessages(obj.items);
      if (Array.isArray(obj.value)) return unwrapMessages(obj.value);
      if (obj.data !== undefined) {
        const nested = unwrapMessages(obj.data);
        if (nested.length > 0) return nested;
      }
      if (obj.result !== undefined) {
        const nested = unwrapMessages(obj.result);
        if (nested.length > 0) return nested;
      }
      if (Array.isArray(obj.content)) {
        for (const part of obj.content) {
          if (part && typeof part === "object" && typeof (part as Record<string, unknown>).text === "string") {
            const nested = unwrapMessages((part as Record<string, unknown>).text);
            if (nested.length > 0) return nested;
          }
        }
      }
      return [];
    };

    const normalizeMessage = (m: Record<string, unknown>, accountLabel: string): Record<string, unknown> => {
      const payloadObj =
        m.payload && typeof m.payload === "object" ? (m.payload as Record<string, unknown>) : null;
      const headers = payloadObj?.headers ?? m.headers;
      const previewObj =
        m.preview && typeof m.preview === "object" ? (m.preview as Record<string, unknown>) : null;
      const fromObj = m.from && typeof m.from === "object" ? (m.from as Record<string, unknown>) : null;
      const fromEmailAddr =
        fromObj?.emailAddress && typeof fromObj.emailAddress === "object"
          ? ((fromObj.emailAddress as Record<string, unknown>).address ??
            (fromObj.emailAddress as Record<string, unknown>).name ??
            "")
          : (fromObj?.emailAddress ?? "");
      const fromVal = String(
        m.sender ??
          (typeof m.from === "string" ? m.from : fromEmailAddr) ??
          extractHeaderVal(headers, "from") ??
          "",
      ).trim();
      const toVal = m.to ?? m.toRecipients ?? extractHeaderVal(headers, "to") ?? "";
      const subjectVal = String(
        m.subject ?? m.title ?? extractHeaderVal(headers, "subject") ?? "",
      ).trim();
      const dateVal = String(
        m.messageTimestamp ??
          m.internalDate ??
          m.date ??
          m.receivedDateTime ??
          extractHeaderVal(headers, "date") ??
          "",
      ).trim();
      const snippetVal = String(
        previewObj?.body ?? m.snippet ?? m.bodyPreview ?? "",
      ).trim();
      const bodyRaw = m.messageText ?? m.body ?? m.text ?? snippetVal ?? "";
      const bodyStr =
        typeof bodyRaw === "object" && bodyRaw !== null
          ? String((bodyRaw as Record<string, unknown>).content ?? JSON.stringify(bodyRaw))
          : String(bodyRaw);
      const labelIds = Array.isArray(m.labelIds)
        ? m.labelIds.map((l) => String(l).toUpperCase())
        : [];
      return {
        id: String(m.messageId ?? m.id ?? ""),
        threadId: String(m.threadId ?? m.conversationId ?? ""),
        from: fromVal,
        to: toVal,
        subject: subjectVal,
        date: dateVal,
        snippet: snippetVal,
        body: bodyStr.slice(0, 2000),
        accountLabel,
        ...(labelIds.length > 0 ? { labelIds, isSent: labelIds.includes("SENT") } : {}),
      };
    };

    if (gmailApp) {
      const connectedAccounts = gmailApp.accounts.filter((a) => a.status === "connected");
      const matchedPreferred = preferredAccountId
        ? gmailApp.accounts.find((a) => {
            const ext = a as { email?: string; label?: string };
            return (
              a.id === preferredAccountId ||
              a.connectedAccountId === preferredAccountId ||
              ext.email === preferredAccountId ||
              ext.label === preferredAccountId
            );
          })
        : undefined;
      const accountsToQuery = preferredAccountId
        ? [matchedPreferred]
        : connectedAccounts.length > 0
          ? connectedAccounts
          : gmailApp.accounts[0]
            ? [gmailApp.accounts[0]]
            : [undefined];

      const explicitlyWantsTrashOrSpam = /\b(?:in|label):(?:trash|spam|anywhere)\b/i.test(query);
      const effectiveQuery = query
        ? explicitlyWantsTrashOrSpam
          ? query
          : `${query} -in:trash -in:spam`
        : "in:inbox -in:trash -in:spam newer_than:14d";

      const toolArgs = {
        query: effectiveQuery,
        max_results: maxResults,
        include_payload: true,
      };

      const accountResults = await Promise.all(
        accountsToQuery.map(async (acc) => {
          const targetAccountId = acc?.connectedAccountId || acc?.id || preferredAccountId;
          const ext = acc as { email?: string; label?: string } | undefined;
          const accountLabel =
            ext?.email || ext?.label || acc?.connectedAccountId || acc?.userId || "";
          const res = await executeComposioAppTool(
            store,
            "gmail",
            "GMAIL_FETCH_EMAILS",
            toolArgs,
            targetAccountId,
          );
          return { res, accountLabel };
        }),
      );

      let anyOk = false;
      let lastError = "";
      const seenIds = new Set<string>();
      const collected: Array<Record<string, unknown>> = [];

      for (const { res, accountLabel } of accountResults) {
        if (!res.ok) {
          lastError = res.error || lastError || "Gmail 查询失败";
          continue;
        }
        anyOk = true;
        const rawList = unwrapMessages(res.data);
        for (const rawMsg of rawList) {
          const normalized = normalizeMessage(rawMsg, accountLabel);
          const labels = Array.isArray(normalized.labelIds) ? (normalized.labelIds as string[]) : [];
          if (!explicitlyWantsTrashOrSpam && (labels.includes("TRASH") || labels.includes("SPAM"))) {
            continue;
          }
          const dedupeKey =
            String(normalized.id || "").trim() ||
            `${normalized.threadId ?? ""}:${normalized.subject ?? ""}:${normalized.date ?? ""}`;
          if (dedupeKey && seenIds.has(dedupeKey)) continue;
          if (dedupeKey) seenIds.add(dedupeKey);
          collected.push(normalized);
        }
      }

      if (!anyOk) {
        return {
          handled: true,
          status: 502,
          payload: { ok: false, error: lastError || "Gmail 查询失败" },
        };
      }

      return {
        handled: true,
        status: 200,
        payload: {
          ok: true,
          provider: "composio:gmail",
          query,
          messages: collected.slice(0, maxResults),
        },
      };
    }

    const outRes = await executeComposioAppTool(
      store,
      "outlook",
      "OUTLOOK_LIST_MESSAGES",
      {
        ...(query ? { search: query } : {}),
        top: maxResults,
      },
      preferredAccountId,
    );
    if (!outRes.ok) {
      return { handled: true, status: 502, payload: { ok: false, error: outRes.error || "Outlook 查询失败" } };
    }
    const activeOutlookAcc = outlookApp?.accounts.find(
      (a) =>
        (preferredAccountId && (a.id === preferredAccountId || a.connectedAccountId === preferredAccountId)) ||
        a.status === "connected",
    ) ?? outlookApp?.accounts[0];
    const outlookExt = activeOutlookAcc as { email?: string; label?: string } | undefined;
    const outlookLabel =
      outlookExt?.email || outlookExt?.label || activeOutlookAcc?.connectedAccountId || activeOutlookAcc?.userId || "";
    const outMessages = unwrapMessages(outRes.data)
      .slice(0, maxResults)
      .map((m) => normalizeMessage(m, outlookLabel));
    return {
      handled: true,
      status: 200,
      payload: { ok: true, provider: "composio:outlook", query, messages: outMessages },
    };
  }

  const inboxReplyEmailParams = method === "POST" ? matchPath(pathname, "/api/inbox/:itemId/reply-email") : null;
  if (inboxReplyEmailParams?.itemId) {
    const itemId = inboxReplyEmailParams.itemId;
    const snap = store.getSnapshot();
    const existing = (snap.inbox ?? []).find((item) => item.id === itemId);
    if (!existing) {
      return {
        handled: true,
        status: 404,
        payload: { ok: false, error: `未找到对应的收件箱条目：${itemId}` },
      };
    }

    const normalized = normalizeInboxItemBucket(existing);
    const meta = (existing.metadata && typeof existing.metadata === "object" ? existing.metadata : {}) as Record<
      string,
      unknown
    >;

    const replyBody = typeof body.body === "string" ? body.body.trim() : "";
    if (!replyBody) {
      return {
        handled: true,
        status: 400,
        payload: { ok: false, error: "回复正文不能为空" },
      };
    }

    const rawTo =
      (typeof body.to === "string" && body.to.trim() ? body.to.trim() : "") ||
      normalized.emailTo ||
      "";
    if (!rawTo) {
      return {
        handled: true,
        status: 400,
        payload: { ok: false, error: "收件人邮箱 (to) 不能为空，请填写有效的邮箱地址" },
      };
    }

    const baseSubject = (normalized.emailSubject || existing.title || "").trim();
    const replySubject =
      typeof body.subject === "string" && body.subject.trim()
        ? body.subject.trim()
        : baseSubject
          ? /^(re|回复)\s*[:：]/i.test(baseSubject)
            ? baseSubject
            : `Re: ${baseSubject}`
          : "Re: (无主题)";

    const replyThreadId =
      (typeof body.threadId === "string" && body.threadId.trim() ? body.threadId.trim() : "") ||
      normalized.emailThreadId ||
      undefined;
    const replyMessageId =
      (typeof body.messageId === "string" && body.messageId.trim() ? body.messageId.trim() : "") ||
      normalized.emailMessageId ||
      undefined;
    const preferredAccountId =
      (typeof body.accountId === "string" && body.accountId.trim() ? body.accountId.trim() : "") ||
      (typeof meta.accountId === "string" && meta.accountId.trim() ? meta.accountId.trim() : undefined);

    const status = await Promise.race([
      getComposioStatus(store),
      new Promise<null>((resolve) => {
        const t = setTimeout(() => resolve(null), CARD_GMAIL_TIMEOUT_MS);
        t.unref?.();
      }),
    ]);

    const gmailApp = status?.configured ? status.apps.find((a) => a.slug === "gmail" && a.connected) : undefined;
    const outlookApp = status?.configured ? status.apps.find((a) => a.slug === "outlook" && a.connected) : undefined;

    if (!gmailApp && !outlookApp) {
      return {
        handled: true,
        status: 400,
        payload: {
          ok: false,
          error: "未连接邮箱账号（请先在插件/集成中连接 Gmail 或 Outlook）",
        },
      };
    }

    const preferOutlook =
      String(existing.sourceChannel ?? "").toLowerCase() === "outlook" && Boolean(outlookApp);

    let sentVia: string;
    let sendRes: { ok: boolean; connected: boolean; data?: unknown; error?: string };

    if (!preferOutlook && gmailApp) {
      sentVia = "composio:gmail";
      sendRes = await executeComposioAppTool(
        store,
        "gmail",
        "GMAIL_SEND_EMAIL",
        {
          recipient_email: rawTo,
          subject: replySubject,
          body: replyBody,
          ...(replyThreadId ? { thread_id: replyThreadId } : {}),
        },
        preferredAccountId,
      );
    } else {
      sentVia = "composio:outlook";
      sendRes = await executeComposioAppTool(
        store,
        "outlook",
        "OUTLOOK_SEND_EMAIL",
        {
          to_email: rawTo,
          subject: replySubject,
          body: replyBody,
          ...(replyMessageId ? { message_id: replyMessageId } : {}),
        },
        preferredAccountId,
      );
    }

    if (!sendRes.connected) {
      return {
        handled: true,
        status: 400,
        payload: {
          ok: false,
          error: "未连接邮箱账号（请先在插件/集成中连接 Gmail 或 Outlook）",
        },
      };
    }

    if (!sendRes.ok) {
      return {
        handled: true,
        status: 502,
        payload: {
          ok: false,
          error: `邮件发送失败：${sendRes.error ?? "未知错误"}`,
        },
      };
    }

    const sentMessageId = extractSentEmailMessageId(sendRes.data);
    const repliedAt = Date.now();

    const updatedItem = store.mutate("inbox_email_replied", (draft) => {
      const inbox = (draft.inbox ??= []);
      const target = inbox.find((i) => i.id === itemId);
      if (!target) return null;
      target.read = true;
      if (target.status === "pending") {
        target.status = "accepted";
      }
      target.metadata = {
        ...(target.metadata && typeof target.metadata === "object" ? target.metadata : {}),
        repliedAt,
        replyText: replyBody,
        replyTo: rawTo,
        replySubject,
        replyStatus: "done",
        sentVia,
        ...(sentMessageId ? { replyMessageId: sentMessageId } : {}),
      };
      return normalizeInboxItemBucket(structuredClone(target));
    });

    return {
      handled: true,
      status: 200,
      payload: {
        ok: true,
        sentVia,
        messageId: sentMessageId,
        item: updatedItem,
      },
    };
  }

  if (method === "POST" && pathname === "/api/doc-categories") {
    const rawName = typeof body.name === "string" ? body.name.trim() : "";
    if (!rawName) {
      return { handled: true, status: 400, payload: { ok: false, error: "Category name is required" } };
    }
    const categories = store.mutate("doc_category_added", (snap) => {
      const list = (snap.docCategories ??= []);
      if (!list.includes(rawName)) {
        list.push(rawName);
      }
      return [...list];
    });
    return { handled: true, status: 200, payload: { ok: true, categories } };
  }

  const delDocCatParams = method === "DELETE" ? matchPath(pathname, "/api/doc-categories/:name") : null;
  if (delDocCatParams?.name) {
    let targetName = delDocCatParams.name;
    try {
      targetName = decodeURIComponent(targetName);
    } catch {
      // keep raw
    }
    targetName = targetName.trim();
    const categories = store.mutate("doc_category_deleted", (snap) => {
      snap.docCategories = (snap.docCategories ?? []).filter((c) => c !== targetName);
      for (const doc of snap.docs ?? []) {
        if (doc.category === targetName) {
          delete doc.category;
        }
      }
      return [...snap.docCategories];
    });
    return { handled: true, status: 200, payload: { ok: true, categories } };
  }

  if (method === "POST" && pathname === "/api/inbox/mark-read") {
    const ids = Array.isArray(body.ids)
      ? body.ids.filter((id): id is string => typeof id === "string" && id.trim().length > 0).map((id) => id.trim())
      : [];
    const rawBucket = typeof body.bucket === "string" ? body.bucket.trim().toLowerCase() : "all";
    const bucketFilter: "reminders" | "mailbox" | "all" =
      rawBucket === "reminders" || rawBucket === "mailbox" ? rawBucket : "all";

    const res = store.mutate("inbox_mark_read", (snap) => {
      const inbox = (snap.inbox ??= []);
      let updatedCount = 0;
      const idSet = new Set(ids);

      for (let i = 0; i < inbox.length; i += 1) {
        const normalized = normalizeInboxItemBucket(inbox[i]!);
        inbox[i] = normalized;
        if (idSet.size > 0) {
          if (idSet.has(normalized.id) && !normalized.read) {
            normalized.read = true;
            updatedCount += 1;
          }
        } else {
          const matchesBucket = bucketFilter === "all" || normalized.bucket === bucketFilter;
          if (matchesBucket && normalized.status !== "pending" && !normalized.read) {
            normalized.read = true;
            updatedCount += 1;
          }
        }
      }

      return { ok: true, updatedCount, items: inbox.map((i) => ({ ...i })) };
    });

    return { handled: true, status: 200, payload: res };
  }

  if (method === "POST" && pathname === "/api/inbox/clear-read") {
    const rawBucket = typeof body.bucket === "string" ? body.bucket.trim().toLowerCase() : "all";
    const bucketFilter: "reminders" | "mailbox" | "all" =
      rawBucket === "reminders" || rawBucket === "mailbox" ? rawBucket : "all";
    const res = store.mutate("inbox_clear_read", (snap) => {
      const inbox = snap.inbox ?? [];
      let removedCount = 0;
      const kept: InboxItem[] = [];
      for (const item of inbox) {
        const normalized = normalizeInboxItemBucket(item);
        const matchesBucket = bucketFilter === "all" || normalized.bucket === bucketFilter;
        if (matchesBucket && normalized.read === true && normalized.status !== "pending") {
          removedCount += 1;
        } else {
          kept.push(normalized);
        }
      }
      snap.inbox = kept;
      return { ok: true, removedCount };
    });
    return { handled: true, status: 200, payload: res };
  }

  const delInboxParams = method === "DELETE" ? matchPath(pathname, "/api/inbox/:itemId") : null;
  if (delInboxParams?.itemId) {
    let targetId = delInboxParams.itemId;
    try {
      targetId = decodeURIComponent(targetId);
    } catch {
      // keep raw
    }
    targetId = targetId.trim();
    const removed = store.mutate("inbox_item_deleted", (snap) => {
      const inbox = snap.inbox ?? [];
      const idx = inbox.findIndex((i) => i.id === targetId);
      if (idx === -1) return false;
      inbox.splice(idx, 1);
      snap.inbox = inbox;
      return true;
    });
    if (!removed) {
      return { handled: true, status: 404, payload: { ok: false, error: `Inbox item not found: ${targetId}` } };
    }
    return { handled: true, status: 200, payload: { ok: true, deletedId: targetId } };
  }

  if (method === "POST" && pathname === "/api/processes/exec") {
    try {
      const snapNow = store.getSnapshotReadOnly();
      const procThreadId = typeof body.threadId === "string" && body.threadId.trim() ? body.threadId.trim() : null;
      const procBotId = typeof body.botId === "string" && body.botId.trim() ? body.botId.trim() : null;
      const procThread = procThreadId ? snapNow.threads.find((t) => t.id === procThreadId) : undefined;
      const procGroup =
        procThread?.kind === "group"
          ? snapNow.groups.find((g) => g.id === procThread.targetId || g.threadId === procThread.id)
          : undefined;
      const ws = resolveThreadExecutionWorkspace(snapNow, procThreadId ?? undefined);
      const workspaceRoot = ws.cwd || snapNow.mountedFolders[0]?.rootPath || store.dataDir;
      const profile = resolveActivePermissionProfile({
        threadId: procThreadId,
        botId: procBotId,
        roomDefaultMode: procGroup?.approvalPolicy === "auto_internal" ? "auto_internal" : null,
      });
      const procRes = await execRealProcessCommand(store, {
        command: String(body.command ?? ""),
        processId: typeof body.processId === "string" ? body.processId : undefined,
        cwd: typeof body.cwd === "string" ? body.cwd : undefined,
        title: typeof body.title === "string" ? body.title : undefined,
        threadId: procThreadId,
        actor: body.actor === "agent" ? "agent" : "user",
        actorName: typeof body.actorName === "string" ? body.actorName : undefined,
        sandbox: { mode: profile.sandbox, workspaceRoot },
      });
      return { handled: true, status: 200, payload: procRes };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return { handled: true, status: 400, payload: { ok: false, error: msg } };
    }
  }

  const postTermActParams = method === "POST" ? matchPath(pathname, "/api/threads/:threadId/terminal-activity") : null;
  if (postTermActParams?.threadId) {
    const command = typeof body.command === "string" ? body.command : "";
    if (!command.trim()) {
      return { handled: true, status: 400, payload: { ok: false, error: "command 不能为空" } };
    }
    const activity = recordTerminalActivity(store, {
      id: typeof body.id === "string" ? body.id : undefined,
      threadId: postTermActParams.threadId,
      actor: body.actor === "agent" ? "agent" : "user",
      actorName: typeof body.actorName === "string" ? body.actorName : body.actor === "agent" ? "Agent" : "用户",
      command,
      output: typeof body.output === "string" ? body.output : "",
      exitCode: typeof body.exitCode === "number" && Number.isFinite(body.exitCode) ? body.exitCode : null,
      status: body.status === "done" || body.status === "error" ? body.status : "running",
      at: typeof body.at === "number" && Number.isFinite(body.at) ? body.at : undefined,
    });
    return { handled: true, status: 200, payload: { ok: true, activity } };
  }

  const scanSkillParams = method === "POST" ? matchPath(pathname, "/api/skills/:id/scan") : null;
  if (scanSkillParams?.id) {
    const skillId = scanSkillParams.id;
    const skill = store.getSnapshot().skills.find((s) => s.id === skillId);
    if (!skill) {
      return { handled: true, status: 404, payload: { ok: false, error: `Skill not found: ${skillId}` } };
    }
    const skillRec = skill as unknown as Record<string, unknown>;
    const contentParts: string[] = [];
    if (typeof skill.description === "string" && skill.description.trim()) contentParts.push(skill.description);
    if (typeof skill.contentMd === "string" && skill.contentMd.trim()) contentParts.push(skill.contentMd);
    if (typeof skillRec.prompt === "string" && skillRec.prompt.trim() && skillRec.prompt !== skill.contentMd) {
      contentParts.push(skillRec.prompt);
    }
    if (typeof skillRec.content === "string" && skillRec.content.trim() && skillRec.content !== skill.contentMd) {
      contentParts.push(skillRec.content);
    }

    const scripts: Array<{ path: string; content: string }> = [];
    const candidateDiskPaths: string[] = [];
    if (typeof skillRec.sourcePath === "string" && skillRec.sourcePath.trim()) {
      candidateDiskPaths.push(skillRec.sourcePath.trim());
    }
    if (!skillId.includes("/") && !skillId.includes("\\") && !skillId.includes("..")) {
      candidateDiskPaths.push(path.join(os.homedir(), ".3pace", "skills", skillId));
      candidateDiskPaths.push(path.join(store.dataDir, "skills", skillId));
    }

    const SCRIPT_EXTS = new Set([".sh", ".bash", ".zsh", ".py", ".js", ".ts", ".mjs", ".cjs"]);
    const visitedPaths = new Set<string>();
    for (const rawDiskPath of candidateDiskPaths) {
      const resolved = path.resolve(rawDiskPath);
      if (visitedPaths.has(resolved) || !fs.existsSync(resolved)) continue;
      visitedPaths.add(resolved);
      try {
        const stat = fs.statSync(resolved);
        if (stat.isFile() && stat.size <= 256 * 1024) {
          const text = fs.readFileSync(resolved, "utf8");
          if (text.trim() && !contentParts.includes(text)) contentParts.push(text);
        } else if (stat.isDirectory()) {
          const skillMdPath = path.join(resolved, "SKILL.md");
          if (fs.existsSync(skillMdPath) && fs.statSync(skillMdPath).isFile()) {
            const mdText = fs.readFileSync(skillMdPath, "utf8");
            if (mdText.trim() && !contentParts.includes(mdText)) contentParts.push(mdText);
          }
          const scriptDirs = [resolved, path.join(resolved, "scripts")];
          for (const dir of scriptDirs) {
            if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) continue;
            for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
              if (!entry.isFile() || scripts.length >= 20) continue;
              const ext = path.extname(entry.name).toLowerCase();
              if (!SCRIPT_EXTS.has(ext)) continue;
              const scriptAbs = path.join(dir, entry.name);
              try {
                const sStat = fs.statSync(scriptAbs);
                if (sStat.size > 64 * 1024) continue;
                scripts.push({
                  path: path.relative(resolved, scriptAbs).split(path.sep).join("/"),
                  content: fs.readFileSync(scriptAbs, "utf8"),
                });
              } catch {
                // ignore unreadable script
              }
            }
          }
        }
      } catch {
        // ignore disk read errors
      }
    }

    const report = scanSkillSecurity({
      name: skill.name,
      content: contentParts.join("\n\n"),
      scripts,
    });
    return { handled: true, status: 200, payload: { ok: true, report } };
  }

  if (method === "POST" && pathname === "/api/skills/install") {
    const rawUrl = typeof body.url === "string" ? body.url.trim() : "";
    const presetId = typeof body.presetId === "string" ? body.presetId.trim() : "";
    const force = body.force === true;

    let fetchedMd = "";
    let fetchedName = "";
    let fetchedDesc = "";

    if (rawUrl) {
      if (!/^https?:\/\//i.test(rawUrl)) {
        return { handled: true, status: 400, payload: { ok: false, error: "技能链接必须以 http:// 或 https:// 开头" } };
      }
      const normalizedUrl = normalizeSkillSourceUrl(rawUrl);
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 10_000);
      try {
        const res = await fetch(normalizedUrl, {
          signal: controller.signal,
          headers: { Accept: "text/plain, text/markdown, */*" },
        });
        if (!res.ok) {
          return {
            handled: true,
            status: 400,
            payload: { ok: false, error: `拉取技能内容失败 (HTTP ${res.status})` },
          };
        }
        fetchedMd = await res.text();
        if (!fetchedMd.trim()) {
          return { handled: true, status: 400, payload: { ok: false, error: "远程技能内容为空" } };
        }
        const parsedMeta = extractSkillMetaFromMarkdown(fetchedMd);
        fetchedName = parsedMeta.name;
        fetchedDesc = parsedMeta.description;
      } catch (err) {
        const msg =
          err instanceof Error && err.name === "AbortError"
            ? "拉取远程技能超时（超过 10 秒）"
            : `拉取远程技能失败：${err instanceof Error ? err.message : String(err)}`;
        return { handled: true, status: 400, payload: { ok: false, error: msg } };
      } finally {
        clearTimeout(timeout);
      }
    }

    const existingPreset = presetId
      ? store.getSnapshot().skills.find((s) => s.id === presetId || s.slug === presetId)
      : undefined;

    const explicitName = typeof body.name === "string" ? body.name.trim() : "";
    const explicitDesc = typeof body.description === "string" ? body.description.trim() : "";
    const explicitPrompt =
      typeof body.prompt === "string"
        ? body.prompt
        : typeof body.contentMd === "string"
          ? body.contentMd
          : "";

    const finalContentMd = fetchedMd || explicitPrompt || existingPreset?.contentMd || "";
    const finalName =
      explicitName ||
      fetchedName ||
      existingPreset?.name ||
      (rawUrl ? deriveSkillNameFromUrl(rawUrl) : "未命名技能");
    const finalDesc = explicitDesc || fetchedDesc || existingPreset?.description || "";

    const report = scanSkillSecurity({
      name: finalName,
      content: [finalDesc, finalContentMd].filter(Boolean).join("\n\n"),
    });

    if (report.riskLevel === "critical" && !force) {
      return {
        handled: true,
        status: 200,
        payload: {
          ok: false,
          blocked: true,
          report,
          error: "安全扫描拦截：检测到高危指令，如需强制安装请确认风险",
        },
      };
    }

    const savedSkill = store.mutate("skill_installed", (snap) => {
      const now = Date.now();
      if (presetId) {
        const target = snap.skills.find((s) => s.id === presetId || s.slug === presetId);
        if (target) {
          target.installed = true;
          if (explicitName) target.name = explicitName;
          if (explicitDesc || fetchedDesc) target.description = finalDesc;
          if (fetchedMd || explicitPrompt) target.contentMd = finalContentMd;
          target.updatedAt = now;
          return target;
        }
      }
      const slug =
        finalName
          .trim()
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, "-")
          .replace(/^-+|-+$/g, "") || makeId("skill").replace(/_/g, "-");
      const rawCategory =
        body.category === undefined || body.category === null
          ? null
          : String(body.category).trim() || null;
      const skill: SkillItem = {
        id: makeId("sk"),
        name: finalName,
        slug,
        description: finalDesc,
        version: "1.0.0",
        author: rawUrl ? "Remote" : (snap.me.name || "Local"),
        installed: true,
        contentMd: finalContentMd,
        category: rawCategory,
        modelRules: [],
        updatedAt: now,
      };
      snap.skills.unshift(skill);
      return skill;
    });

    return {
      handled: true,
      status: 200,
      payload: { ok: true, skill: savedSkill, report },
    };
  }

  // v0.3.0 Optional Self-Hosted Cloud Sync mutation routes
  if (method === "POST" && pathname === "/api/cloud-sync/config") {
    const config = updateCloudSyncConfig(store, {
      ...(typeof body.enabled === "boolean" ? { enabled: body.enabled } : {}),
      ...(typeof body.cloudUrl === "string" ? { cloudUrl: body.cloudUrl } : {}),
      ...("adminSecret" in body
        ? { adminSecret: body.adminSecret === null ? null : typeof body.adminSecret === "string" ? body.adminSecret : undefined }
        : {}),
      ...(typeof body.syncMyAll === "boolean" ? { syncMyAll: body.syncMyAll } : {}),
      ...(typeof body.syncAttachments === "boolean" ? { syncAttachments: body.syncAttachments } : {}),
      ...(typeof body.maxAttachmentMb === "number" ? { maxAttachmentMb: body.maxAttachmentMb } : {}),
      ...(typeof body.e2eeEnabled === "boolean" ? { e2eeEnabled: body.e2eeEnabled } : {}),
    });
    return { handled: true, status: 200, payload: { ok: true, config } };
  }

  if (method === "POST" && pathname === "/api/cloud-sync/test") {
    const result = await testCloudSyncConnection(store, {
      ...(typeof body.cloudUrl === "string" ? { cloudUrl: body.cloudUrl } : {}),
      ...(typeof body.adminSecret === "string" ? { adminSecret: body.adminSecret } : {}),
    });
    return { handled: true, status: 200, payload: result };
  }

  if (method === "POST" && pathname === "/api/cloud-sync/share") {
    const targetKind = String(body.targetKind ?? "").trim() as "friend" | "group" | "project";
    const targetId = String(body.targetId ?? "").trim();
    const targetName = typeof body.targetName === "string" ? body.targetName : targetId;
    const result = await createCloudSyncShare(store, { targetKind, targetId, targetName });
    return { handled: true, status: result.status ?? (result.ok ? 200 : 400), payload: result };
  }

  const revokeCloudShareParams = method === "DELETE" ? matchPath(pathname, "/api/cloud-sync/share/:grantId") : null;
  if (revokeCloudShareParams?.grantId) {
    const result = await revokeCloudSyncShare(store, decodeURIComponent(revokeCloudShareParams.grantId));
    return { handled: true, status: result.status ?? (result.ok ? 200 : 404), payload: result };
  }

  if (method === "POST" && pathname === "/api/cloud-sync/sync-now") {
    const result = await runCloudSyncNow(store);
    return { handled: true, status: 200, payload: result };
  }

  // v0.3.1 Stateful PTY Interactive Terminal mutation routes
  if (method === "POST" && pathname === "/api/ide/terminal/sessions") {
    const res = createTerminalSession({
      ...(typeof body.cwd === "string" ? { cwd: body.cwd } : {}),
      ...(typeof body.cols === "number" ? { cols: body.cols } : {}),
      ...(typeof body.rows === "number" ? { rows: body.rows } : {}),
    });
    return { handled: true, status: res.status ?? (res.ok ? 200 : 400), payload: res };
  }

  const ptyWriteParams = method === "POST" ? matchPath(pathname, "/api/ide/terminal/sessions/:id/write") : null;
  if (ptyWriteParams?.id) {
    const data = typeof body.data === "string" ? body.data : "";
    const res = writeTerminalSession(decodeURIComponent(ptyWriteParams.id), data);
    return { handled: true, status: res.status ?? (res.ok ? 200 : 404), payload: res };
  }

  const ptySignalParams = method === "POST" ? matchPath(pathname, "/api/ide/terminal/sessions/:id/signal") : null;
  if (ptySignalParams?.id) {
    const signal = String(body.signal ?? "SIGINT").toUpperCase() as "SIGINT" | "SIGTERM";
    const res = signalTerminalSession(decodeURIComponent(ptySignalParams.id), signal);
    return { handled: true, status: res.status ?? (res.ok ? 200 : 400), payload: res };
  }

  const ptyResizeParams = method === "POST" ? matchPath(pathname, "/api/ide/terminal/sessions/:id/resize") : null;
  if (ptyResizeParams?.id) {
    const res = resizeTerminalSession(decodeURIComponent(ptyResizeParams.id), body.cols, body.rows);
    return { handled: true, status: res.status ?? (res.ok ? 200 : 400), payload: res };
  }

  const ptyDeleteParams = method === "DELETE" ? matchPath(pathname, "/api/ide/terminal/sessions/:id") : null;
  if (ptyDeleteParams?.id) {
    const res = closeTerminalSession(decodeURIComponent(ptyDeleteParams.id));
    return { handled: true, status: res.status ?? (res.ok ? 200 : 404), payload: res };
  }

  // ── Room-Scoped, Multi-Profile Live Browser Controller (+ Electron Bridge Proxy) ──
  if (method === "POST" && pathname === "/api/browser/profiles") {
    const res = await createBrowserProfile({
      name: typeof body.name === "string" ? body.name : "",
      ...(typeof body.roomId === "string" && body.roomId.trim() ? { roomId: body.roomId.trim() } : {}),
      ...(typeof body.activate === "boolean" ? { activate: body.activate } : {}),
    });
    return { handled: true, status: res.ok ? 200 : 400, payload: res };
  }

  if (method === "POST" && pathname === "/api/browser/launch") {
    const res = await launchLiveBrowser(store.dataDir, {
      ...(typeof body.url === "string" && body.url.trim() ? { url: body.url.trim() } : {}),
      ...(typeof body.headless === "boolean" ? { headless: body.headless } : {}),
      ...(typeof body.profileDir === "string" && body.profileDir.trim()
        ? { profileDir: body.profileDir.trim() }
        : {}),
      ...(typeof body.profileId === "string" && body.profileId.trim()
        ? { profileId: body.profileId.trim() }
        : {}),
      ...(typeof body.roomId === "string" && body.roomId.trim() ? { roomId: body.roomId.trim() } : {}),
      ...(typeof body.botName === "string" && body.botName.trim() ? { botName: body.botName.trim() } : {}),
    });
    return { handled: true, status: res.ok ? 200 : 400, payload: res };
  }

  if (method === "POST" && pathname === "/api/browser/navigate") {
    const roomIdArg = typeof body.roomId === "string" && body.roomId.trim() ? body.roomId.trim() : "";
    const botNameArg = typeof body.botName === "string" && body.botName.trim() ? body.botName.trim() : "";
    const navUrl = String(body.url ?? "").trim();
    const revealScreen = body.revealScreen === true;
    const approvedCardId =
      typeof body.approvedCardId === "string" && body.approvedCardId.trim()
        ? body.approvedCardId.trim()
        : undefined;
    const sensitiveNav = classifySensitiveBrowserAction("browser_navigate", body, navUrl);
    if (sensitiveNav) {
      const gateArgs: Record<string, unknown> = { ...body };
      delete gateArgs.approvedCardId;
      const gate = invokeRegisteredTool(store, {
        tool: "browser_navigate",
        botId: resolveBrowserGateBotId(store, body, botNameArg),
        ...(roomIdArg ? { threadId: roomIdArg } : {}),
        ...(approvedCardId ? { approvedCardId } : {}),
        args: gateArgs,
        _skipAsyncDispatch: true,
      });
      if (!gate.ok) {
        const card = gate.actionCard as { id?: string; sensitiveAction?: unknown } | undefined;
        return {
          handled: true,
          status: 403,
          payload: {
            ok: false,
            requiresApproval: true,
            cardId: card?.id ?? null,
            status: gate.status,
            code: gate.code,
            reason: gate.reason,
            sensitiveAction: card?.sensitiveAction ?? null,
            actionCard: gate.actionCard,
            needsYou: gate.needsYou,
          },
        };
      }
    }
    const res = await navigateLiveBrowser(navUrl, store.dataDir, {
      ...(roomIdArg ? { roomId: roomIdArg } : {}),
      ...(typeof body.tabId === "string" && body.tabId.trim() ? { tabId: body.tabId.trim() } : {}),
      ...(typeof body.sessionId === "string" && body.sessionId.trim() ? { sessionId: body.sessionId.trim() } : {}),
      ...(botNameArg ? { botName: botNameArg } : {}),
      revealScreen,
    });
    if (res.ok && roomIdArg && revealScreen) {
      const targetUrl = res.url || navUrl;
      store.mutate("shared_screen_auto_open", (draft) => {
        const grp = draft.groups.find((g) => g.threadId === roomIdArg || g.id === roomIdArg);
        if (!grp) return;
        grp.sharedScreen = {
          ...(grp.sharedScreen ?? {}),
          activeKind: "browser",
          browserUrl: targetUrl || null,
          openedBy: botNameArg || "AI",
          updatedAt: Date.now(),
        };
      });
    }
    return { handled: true, status: res.ok ? 200 : 400, payload: res };
  }

  if (method === "POST" && pathname === "/api/browser/action") {
    const roomIdArg = typeof body.roomId === "string" && body.roomId.trim() ? body.roomId.trim() : "";
    const botNameArg = typeof body.botName === "string" && body.botName.trim() ? body.botName.trim() : "";
    const actionArg = typeof body.action === "string" ? body.action.trim() : "";
    const revealScreen = body.revealScreen === true;
    const approvedCardId =
      typeof body.approvedCardId === "string" && body.approvedCardId.trim()
        ? body.approvedCardId.trim()
        : undefined;
    const currentUrl =
      getLiveBrowserRoomUrl(roomIdArg) ||
      (typeof body.pageUrl === "string" && body.pageUrl.trim()) ||
      (typeof body.url === "string" && body.url.trim()) ||
      "";
    const sensitiveAct = classifySensitiveBrowserAction("browser_action", body, currentUrl);
    if (sensitiveAct) {
      const gateArgs: Record<string, unknown> = { ...body };
      delete gateArgs.approvedCardId;
      const gate = invokeRegisteredTool(store, {
        tool: "browser_action",
        botId: resolveBrowserGateBotId(store, body, botNameArg),
        ...(roomIdArg ? { threadId: roomIdArg } : {}),
        ...(approvedCardId ? { approvedCardId } : {}),
        args: gateArgs,
        _skipAsyncDispatch: true,
      });
      if (!gate.ok) {
        const card = gate.actionCard as { id?: string; sensitiveAction?: unknown } | undefined;
        return {
          handled: true,
          status: 403,
          payload: {
            ok: false,
            requiresApproval: true,
            cardId: card?.id ?? null,
            status: gate.status,
            code: gate.code,
            reason: gate.reason,
            sensitiveAction: card?.sensitiveAction ?? null,
            actionCard: gate.actionCard,
            needsYou: gate.needsYou,
          },
        };
      }
    }
    const res = await dispatchLiveBrowserAction(
      {
        ...(body as unknown as Parameters<typeof dispatchLiveBrowserAction>[0]),
        revealScreen,
      },
      store.dataDir,
    );
    if (
      res.ok &&
      revealScreen &&
      roomIdArg &&
      botNameArg &&
      actionArg &&
      actionArg !== "dock_background" &&
      actionArg !== "close_tab" &&
      actionArg !== "set_profile"
    ) {
      store.mutate("shared_screen_auto_open", (draft) => {
        const grp = draft.groups.find((g) => g.threadId === roomIdArg || g.id === roomIdArg);
        if (!grp) return;
        grp.sharedScreen = {
          ...(grp.sharedScreen ?? {}),
          activeKind: "browser",
          browserUrl: res.url || grp.sharedScreen?.browserUrl || null,
          openedBy: botNameArg,
          updatedAt: Date.now(),
        };
      });
    }
    return { handled: true, status: res.ok ? 200 : 400, payload: res };
  }

  if (method === "POST" && pathname === "/api/browser/open-headed") {
    const res = await openLiveBrowserHeaded(
      typeof body.roomId === "string" && body.roomId.trim() ? body.roomId.trim() : undefined,
      typeof body.url === "string" && body.url.trim() ? body.url.trim() : undefined,
      typeof body.profileId === "string" && body.profileId.trim() ? body.profileId.trim() : undefined,
      store.dataDir,
    );
    return { handled: true, status: res.ok ? 200 : 400, payload: res };
  }

  if (method === "POST" && pathname === "/api/browser/stop") {
    const res = await stopLiveBrowser({
      ...(typeof body.roomId === "string" && body.roomId.trim() ? { roomId: body.roomId.trim() } : {}),
    });
    return { handled: true, status: 200, payload: res };
  }

  // ── v0.4.0 / v0.4.1 / v0.4.5 Unified Workflow Net (Mutation Routes) ───────
  const buildRealWorkflowAgentExecutor = (dryRun?: boolean): WorkflowNetAgentExecutor | undefined =>
    buildRealWorkflowAgentExecutorForStore(store, dryRun);

  if (method === "POST" && pathname === "/api/internal/collab/run-workflow-net") {
    const snapNow = store.getSnapshot();
    const threadIdArg =
      (typeof body.threadId === "string" && body.threadId.trim()) ||
      snapNow.threads[0]?.id ||
      snapNow.bots[0]?.dmThreadId ||
      null;
    const initiatorBotId =
      typeof body.initiatorBotId === "string" && body.initiatorBotId.trim() ? body.initiatorBotId.trim() : null;
    const resolved = resolveOrCreateDynamicWorkflowNet(store, {
      threadId: threadIdArg,
      projectId: typeof body.projectId === "string" ? body.projectId : null,
      netId: typeof body.netId === "string" ? body.netId : null,
      netName: typeof body.netName === "string" ? body.netName : null,
      triggerInput: typeof body.triggerInput === "string" ? body.triggerInput : undefined,
      dynamicBlocks: Array.isArray(body.dynamicBlocks) ? (body.dynamicBlocks as DynamicLegoBlockSpec[]) : undefined,
      initiatorBotId,
    });
    if (!resolved.ok || !resolved.net) {
      return {
        handled: true,
        status: resolved.status ?? 400,
        payload: { ok: false, error: resolved.error || "Failed to resolve or create Workflow Net" },
      };
    }
    const ws = resolveThreadExecutionWorkspace(snapNow, threadIdArg ?? undefined);
    const executor = buildRealWorkflowAgentExecutor(body.dryRun === true);
    const runRes = await startWorkflowNetRun(store, resolved.net.id, {
      threadId: threadIdArg,
      initiatorBotId,
      triggerInput: typeof body.triggerInput === "string" ? body.triggerInput : undefined,
      async: true,
      ...(typeof body.dryRun === "boolean" ? { dryRun: body.dryRun } : {}),
      ...(ws.cwd ? { cwd: ws.cwd } : {}),
      ...(executor ? { executeAgentNode: executor } : {}),
    });
    if (!runRes.ok || !runRes.run) {
      return {
        handled: true,
        status: runRes.status ?? 400,
        payload: { ok: false, error: runRes.error || "Failed to start Workflow Net run" },
      };
    }
    return {
      handled: true,
      status: 200,
      payload: {
        ok: true,
        runId: runRes.run.id,
        netId: resolved.net.id,
        netName: resolved.net.name,
        status: runRes.run.status,
      },
    };
  }

  if (method === "POST" && pathname === "/api/workflow-nets/distill") {
    const res = distillWorkflowNetFromThread(store, {
      threadId: typeof body.threadId === "string" ? body.threadId : "",
      ...(typeof body.name === "string" && body.name.trim() ? { name: body.name.trim() } : {}),
      ...(typeof body.hint === "string" && body.hint.trim() ? { hint: body.hint.trim() } : {}),
    });
    return { handled: true, status: res.status ?? (res.ok ? 200 : 400), payload: res };
  }

  if (method === "POST" && pathname === "/api/workflow-nets/generate") {
    const res = generateWorkflowNetFromPrompt(store, {
      prompt: typeof body.prompt === "string" ? body.prompt : "",
      threadId: typeof body.threadId === "string" ? body.threadId : null,
      projectId: typeof body.projectId === "string" ? body.projectId : null,
      createdBy: body.createdBy === "bot" ? "bot" : "user",
      initiatorBotId: typeof body.initiatorBotId === "string" && body.initiatorBotId.trim() ? body.initiatorBotId.trim() : null,
    });
    return { handled: true, status: res.status ?? (res.ok ? 200 : 400), payload: res };
  }

  if (method === "POST" && pathname === "/api/workflow-nets/run-ephemeral") {
    let triggerInput =
      typeof body.triggerInput === "string"
        ? body.triggerInput
        : typeof body.taskPrompt === "string"
          ? body.taskPrompt
          : typeof body.inputText === "string"
            ? body.inputText
            : undefined;
    const threadIdArg = typeof body.threadId === "string" ? body.threadId : null;
    const snapNow = store.getSnapshot();

    if (body.includeRecentContext !== false && threadIdArg) {
      const trimmedInput = (triggerInput ?? "").trim();
      if (trimmedInput.length < 240) {
        const recentMsgs = (snapNow.messagesByThread[threadIdArg] ?? [])
          .filter((m) => typeof m.text === "string" && m.text.trim().length > 0)
          .slice(-5);
        if (recentMsgs.length > 0) {
          const summary = recentMsgs
            .map((m) => `${m.senderName || m.role}: ${m.text.trim().slice(0, 300)}`)
            .join("\n");
          triggerInput = trimmedInput
            ? `${trimmedInput}\n\n[最近对话上下文]\n${summary}`
            : `[最近对话上下文]\n${summary}`;
        }
      }
    }

    const ws = resolveThreadExecutionWorkspace(snapNow, threadIdArg ?? undefined);
    const executor = buildRealWorkflowAgentExecutor(body.dryRun === true);
    const isAsyncRun = body.async !== false && body.dryRun !== true;
    const initiatorBotId =
      typeof body.initiatorBotId === "string" && body.initiatorBotId.trim() ? body.initiatorBotId.trim() : null;
    const res = await startEphemeralWorkflowNetRun(
      store,
      {
        name: typeof body.name === "string" ? body.name : undefined,
        description: typeof body.description === "string" ? body.description : undefined,
        nodes: body.nodes,
        edges: body.edges,
        threadId: threadIdArg,
        projectId: typeof body.projectId === "string" ? body.projectId : null,
        createdBy: body.createdBy === "bot" ? "bot" : "user",
        initiatorBotId,
      },
      {
        threadId: threadIdArg,
        requesterUserId: typeof body.requesterUserId === "string" ? body.requesterUserId : null,
        requesterName: typeof body.requesterName === "string" ? body.requesterName : null,
        initiatorBotId,
        ...(triggerInput !== undefined ? { triggerInput } : {}),
        ...(typeof body.dryRun === "boolean" ? { dryRun: body.dryRun } : {}),
        ...(isAsyncRun ? { async: true } : {}),
        ...(ws.cwd ? { cwd: ws.cwd } : {}),
        ...(executor ? { executeAgentNode: executor } : {}),
      },
    );
    return { handled: true, status: res.status ?? (res.ok ? 200 : 400), payload: res };
  }

  if (method === "POST" && pathname === "/api/workflow-nets") {
    const res = createWorkflowNet(store, body as Partial<WorkflowNetDefinition>);
    return { handled: true, status: res.status ?? (res.ok ? 200 : 400), payload: res };
  }

  const wfGateParams = method === "POST" ? matchPath(pathname, "/api/workflow-nets/runs/:runId/gate") : null;
  if (wfGateParams?.runId) {
    const runId = decodeURIComponent(wfGateParams.runId);
    const existingRun = getWorkflowNetRun(store, runId);
    const ws = resolveThreadExecutionWorkspace(store.getSnapshot(), existingRun?.threadId ?? undefined);
    const decision = body.decision === "reject" ? "reject" : "approve";
    const executor = buildRealWorkflowAgentExecutor(body.dryRun === true);
    const res = await resolveWorkflowNetGate(store, runId, {
      decision,
      ...(typeof body.comment === "string" ? { comment: body.comment } : {}),
      ...(ws.cwd ? { cwd: ws.cwd } : {}),
      ...(executor ? { executeAgentNode: executor } : {}),
    });
    return { handled: true, status: res.status ?? (res.ok ? 200 : 400), payload: res };
  }

  const wfCancelParams = method === "POST" ? matchPath(pathname, "/api/workflow-nets/runs/:runId/cancel") : null;
  if (wfCancelParams?.runId) {
    const res = cancelWorkflowNetRun(store, decodeURIComponent(wfCancelParams.runId));
    return { handled: true, status: res.status ?? (res.ok ? 200 : 400), payload: res };
  }

  const wfRunParams = method === "POST" ? matchPath(pathname, "/api/workflow-nets/:id/run") : null;
  if (wfRunParams?.id) {
    let triggerInput =
      typeof body.triggerInput === "string"
        ? body.triggerInput
        : typeof body.inputText === "string"
          ? body.inputText
          : undefined;
    const threadIdArg = typeof body.threadId === "string" ? body.threadId : null;
    const snapNow = store.getSnapshot();

    if (body.includeRecentContext !== false && threadIdArg) {
      const trimmedInput = (triggerInput ?? "").trim();
      if (trimmedInput.length < 240) {
        const recentMsgs = (snapNow.messagesByThread[threadIdArg] ?? [])
          .filter((m) => typeof m.text === "string" && m.text.trim().length > 0)
          .slice(-5);
        if (recentMsgs.length > 0) {
          const summary = recentMsgs
            .map((m) => `${m.senderName || m.role}: ${m.text.trim().slice(0, 300)}`)
            .join("\n");
          triggerInput = trimmedInput
            ? `${trimmedInput}\n\n[最近对话上下文]\n${summary}`
            : `[最近对话上下文]\n${summary}`;
        }
      }
    }

    const ws = resolveThreadExecutionWorkspace(snapNow, threadIdArg ?? undefined);
    const executor = buildRealWorkflowAgentExecutor(body.dryRun === true);
    const isAsyncRun = body.async === true && body.dryRun !== true;
    const res = await startWorkflowNetRun(store, decodeURIComponent(wfRunParams.id), {
      threadId: threadIdArg,
      requesterUserId: typeof body.requesterUserId === "string" ? body.requesterUserId : null,
      requesterName: typeof body.requesterName === "string" ? body.requesterName : null,
      initiatorBotId: typeof body.initiatorBotId === "string" && body.initiatorBotId.trim() ? body.initiatorBotId.trim() : null,
      ...(triggerInput !== undefined ? { triggerInput } : {}),
      ...(typeof body.dryRun === "boolean" ? { dryRun: body.dryRun } : {}),
      ...(isAsyncRun ? { async: true } : {}),
      ...(ws.cwd ? { cwd: ws.cwd } : {}),
      ...(executor ? { executeAgentNode: executor } : {}),
    });
    return { handled: true, status: res.status ?? (res.ok ? 200 : 400), payload: res };
  }

  const wfPatchParams = method === "PATCH" ? matchPath(pathname, "/api/workflow-nets/:id") : null;
  if (wfPatchParams?.id) {
    const res = updateWorkflowNet(
      store,
      decodeURIComponent(wfPatchParams.id),
      body as Partial<WorkflowNetDefinition>,
    );
    return { handled: true, status: res.status ?? (res.ok ? 200 : 400), payload: res };
  }

  const wfDeleteParams = method === "DELETE" ? matchPath(pathname, "/api/workflow-nets/:id") : null;
  if (wfDeleteParams?.id) {
    const res = deleteWorkflowNet(store, decodeURIComponent(wfDeleteParams.id));
    return { handled: true, status: res.status ?? (res.ok ? 200 : 400), payload: res };
  }

  if (method === "POST" && pathname === "/api/cards/email-send") {
    const res = createEmailSendConfirmCard(store, {
      threadId: typeof body.threadId === "string" ? body.threadId : undefined,
      botId: typeof body.botId === "string" ? body.botId : undefined,
      to: typeof body.to === "string" ? body.to : "",
      cc: typeof body.cc === "string" ? body.cc : undefined,
      subject: typeof body.subject === "string" ? body.subject : "",
      body: typeof body.body === "string" ? body.body : "",
      attachments: Array.isArray(body.attachments) ? (body.attachments as string[]) : undefined,
      accountId: typeof body.accountId === "string" ? body.accountId : undefined,
      reason: typeof body.reason === "string" ? body.reason : undefined,
      replyToThreadId: typeof body.replyToThreadId === "string" ? body.replyToThreadId : undefined,
      targetName: typeof body.targetName === "string" ? body.targetName : undefined,
      actionSummary: typeof body.actionSummary === "string" ? body.actionSummary : undefined,
    });
    if (!res.ok) {
      return { handled: true, status: 400, payload: res };
    }
    return { handled: true, status: 200, payload: res };
  }

  const resolveEmailCardParams =
    method === "POST" ? matchPath(pathname, "/api/cards/:cardId/resolve-email") : null;
  if (resolveEmailCardParams?.cardId) {
    const cardId = decodeURIComponent(resolveEmailCardParams.cardId);
    const snapNow = store.getSnapshot();
    let existingCard: import("@3pace/shared").ActionCardPayload | null = null;
    for (const msgs of Object.values(snapNow.messagesByThread ?? {})) {
      for (const m of msgs ?? []) {
        if (m.actionCard?.id === cardId) {
          existingCard = m.actionCard;
          break;
        }
      }
      if (existingCard) break;
    }
    if (!existingCard || existingCard.kind !== "email_send_confirm") {
      return { handled: true, status: 404, payload: { ok: false, sent: false, error: `Email confirm card not found: ${cardId}` } };
    }

    const decisionRaw = String(body.decision ?? "approve").trim().toLowerCase();
    const isDeny = decisionRaw === "deny" || decisionRaw === "denied" || decisionRaw === "reject" || decisionRaw === "cancel";
    if (isDeny) {
      const updated = store.mutate("email_send_card_denied", (snap) => {
        for (const msgs of Object.values(snap.messagesByThread ?? {})) {
          for (const m of msgs ?? []) {
            if (m.actionCard?.id === cardId) {
              m.actionCard.status = "denied";
              m.actionCard.resolvedAt = Date.now();
              snap.needsYou = snap.needsYou.filter((n) => n.actionCardId !== cardId);
              return m.actionCard;
            }
          }
        }
        return null;
      });
      return {
        handled: true,
        status: 200,
        payload: { ok: true, sent: false, error: null, status: "denied", card: updated },
      };
    }

    const baseDraft = existingCard.emailDraft ?? { to: "", subject: "", body: "" };
    const finalDraft = {
      to: typeof body.to === "string" && body.to.trim() ? body.to.trim() : baseDraft.to,
      ...(typeof body.cc === "string"
        ? (body.cc.trim() ? { cc: body.cc.trim() } : {})
        : baseDraft.cc
          ? { cc: baseDraft.cc }
          : {}),
      subject: typeof body.subject === "string" ? body.subject.trim() : baseDraft.subject,
      body: typeof body.body === "string" ? body.body : baseDraft.body,
      ...(baseDraft.attachments ? { attachments: baseDraft.attachments } : {}),
      ...(typeof body.accountId === "string" && body.accountId.trim()
        ? { accountId: body.accountId.trim() }
        : baseDraft.accountId
          ? { accountId: baseDraft.accountId }
          : {}),
      ...(baseDraft.reason ? { reason: baseDraft.reason } : {}),
      ...(typeof body.replyToThreadId === "string" && body.replyToThreadId.trim()
        ? { replyToThreadId: body.replyToThreadId.trim() }
        : baseDraft.replyToThreadId
          ? { replyToThreadId: baseDraft.replyToThreadId }
          : {}),
    };
    if (!finalDraft.to) {
      return { handled: true, status: 400, payload: { ok: false, sent: false, error: "收件人 (to) 不能为空" } };
    }

    // IMPORTANT: finalDraft.reason is strictly internal-only for the user's review card
    // and MUST NEVER be passed to GMAIL_SEND_EMAIL or injected into the customer email body.
    const sendRes = await executeComposioGmailTool(
      store,
      "GMAIL_SEND_EMAIL",
      {
        recipient_email: finalDraft.to,
        subject: finalDraft.subject,
        body: finalDraft.body,
        ...(finalDraft.cc ? { cc: finalDraft.cc } : {}),
        ...(finalDraft.replyToThreadId ? { thread_id: finalDraft.replyToThreadId } : {}),
      },
      finalDraft.accountId,
    );

    if (sendRes.connected && !sendRes.ok) {
      return {
        handled: true,
        status: 200,
        payload: { ok: false, sent: false, error: sendRes.error ?? "邮件发送失败", status: existingCard.status, card: existingCard },
      };
    }

    const updated = store.mutate("email_send_card_approved", (snap) => {
      for (const msgs of Object.values(snap.messagesByThread ?? {})) {
        for (const m of msgs ?? []) {
          if (m.actionCard?.id === cardId) {
            m.actionCard.emailDraft = finalDraft;
            m.actionCard.status = "approved_once";
            m.actionCard.resolvedAt = Date.now();
            snap.needsYou = snap.needsYou.filter((n) => n.actionCardId !== cardId);
            return m.actionCard;
          }
        }
      }
      return null;
    });

    return {
      handled: true,
      status: 200,
      payload: {
        ok: true,
        sent: sendRes.ok && sendRes.connected,
        error: sendRes.connected ? null : (sendRes.error ?? "Composio Gmail 未连接"),
        status: "approved_once",
        card: updated,
      },
    };
  }

  if (method === "DELETE" && pathname === "/api/site-credentials") {
    const auth = requireTrustedLocalOwner(store, pathname, reqCtx);
    if (!auth.ok) {
      return { handled: true, status: auth.status, payload: auth.payload };
    }
    const rawOrigin = typeof body.origin === "string" ? body.origin.trim() : "";
    if (!rawOrigin) {
      return { handled: true, status: 400, payload: { ok: false, error: "缺少 origin 参数" } };
    }
    const removed = removeSiteCredential(store.dataDir, rawOrigin);
    return { handled: true, status: 200, payload: { ok: true, removed } };
  }

  const deleteSiteCredParams =
    method === "DELETE" ? matchPath(pathname, "/api/site-credentials/:origin") : null;
  if (deleteSiteCredParams?.origin) {
    const auth = requireTrustedLocalOwner(store, pathname, reqCtx);
    if (!auth.ok) {
      return { handled: true, status: auth.status, payload: auth.payload };
    }
    const decodedOrigin = decodeURIComponent(deleteSiteCredParams.origin);
    const removed = removeSiteCredential(store.dataDir, decodedOrigin);
    return { handled: true, status: 200, payload: { ok: true, removed } };
  }

  if (method === "POST" && pathname === "/api/cards/login-challenge") {
    const rawFields = Array.isArray(body.fields) ? (body.fields as LoginChallengeField[]) : undefined;
    const rawOtpMode =
      body.otpMode === "otp_permission" || body.otpMode === "otp_manual" || body.otpMode === "credentials"
        ? body.otpMode
        : undefined;
    const rawSiteName = typeof body.siteName === "string" ? body.siteName : "";
    const rawUrl = typeof body.url === "string" ? body.url : "";
    const rawEmailHint = typeof body.emailHint === "string" ? body.emailHint : undefined;
    const rawThreadId = typeof body.threadId === "string" ? body.threadId : undefined;
    const hasOtpField = Boolean(rawFields?.some((f) => f && f.kind === "otp"));
    const isOtpChallenge = hasOtpField || rawOtpMode === "otp_permission" || rawOtpMode === "otp_manual";

    let resolvedOtpMode: "credentials" | "otp_permission" | "otp_manual" | undefined = rawOtpMode;
    let resolvedOtpSourceHint = typeof body.otpSourceHint === "string" ? body.otpSourceHint : undefined;
    let resolvedCanFetchEmailOtp = body.canFetchEmailOtp === true;

    if (isOtpChallenge) {
      const otpChallengeKey: OtpChallengeKey = {
        site: rawUrl.trim() || rawSiteName.trim(),
        account: (rawEmailHint ?? (typeof body.account === "string" ? body.account : "")).trim(),
        challengeId:
          typeof body.challengeId === "string" && body.challengeId.trim()
            ? body.challengeId.trim()
            : makeId("otpchal"),
        challengeStartedAt:
          typeof body.challengeStartedAt === "number" && Number.isFinite(body.challengeStartedAt)
            ? body.challengeStartedAt
            : Date.now(),
      };
      const otpDeps = createStoreOtpResolverDeps(store, {
        hasConnectedGmail: () => hasConnectedComposioEmailSync(store),
        fetchGmailMessages: (query) =>
          executeComposioGmailTool(store, "GMAIL_FETCH_EMAILS", {
            query,
            max_results: 5,
            include_payload: true,
          }),
      });
      const otpResult = await resolveBoundOtp(
        otpChallengeKey,
        {
          ...(body.allowOnce === true ? { allowOnce: true } : {}),
        },
        otpDeps,
        otpChallengeLedger,
      );
      if (otpResult.status === "resolved") {
        const redeemed = otpChallengeLedger.redeemRefWithStatus(otpResult.otpRefId, otpChallengeKey);
        if (redeemed.ok) {
          const otpFieldName = rawFields?.find((f) => f.kind === "otp")?.name ?? "otp";
          const targetOrigin = normalizeCredentialOrigin(rawUrl || rawSiteName);
          const roomId = rawThreadId?.trim() || "default";
          const liveOrigin = normalizeCredentialOrigin(getLiveBrowserRoomUrl(roomId));
          if (targetOrigin && liveOrigin && liveOrigin === targetOrigin) {
            void dispatchLiveBrowserAction(
              {
                action: "type",
                selector: `input[name="${otpFieldName}"], input[id="${otpFieldName}"], input[autocomplete="one-time-code"]`,
                text: redeemed.code,
                roomId,
                expectedOrigin: targetOrigin,
                revealScreen: false,
              },
              store.dataDir,
            ).catch(() => {});
          }
          return {
            handled: true,
            status: 200,
            payload: {
              ok: true,
              status: "executed",
              otpAutoFilled: true,
              tier: 1,
              sourceLabel: otpResult.sourceLabel,
              filledFields: [otpFieldName],
              challengeId: otpChallengeKey.challengeId,
            },
          };
        }
        resolvedOtpMode = "otp_manual";
        resolvedCanFetchEmailOtp = false;
      } else if (otpResult.status === "permission_required") {
        resolvedOtpMode = "otp_permission";
        resolvedOtpSourceHint = otpResult.otpSourceHint;
        resolvedCanFetchEmailOtp = true;
      } else if (otpResult.status === "ambiguous_ask_human") {
        resolvedOtpMode = "otp_manual";
        resolvedOtpSourceHint =
          resolvedOtpSourceHint ??
          `检测到 ${otpResult.candidateCount} 个候选验证码，请人工确认后输入`;
        resolvedCanFetchEmailOtp = false;
      } else {
        resolvedOtpMode = "otp_manual";
        resolvedCanFetchEmailOtp = false;
      }
    }

    const res = createLoginChallengeCard(store, {
      threadId: rawThreadId,
      botId: typeof body.botId === "string" ? body.botId : undefined,
      appId: typeof body.appId === "string" ? body.appId : undefined,
      siteName: rawSiteName,
      url: rawUrl,
      fields: rawFields,
      canFetchEmailOtp: resolvedCanFetchEmailOtp,
      emailHint: rawEmailHint,
      actionSummary: typeof body.actionSummary === "string" ? body.actionSummary : undefined,
      rememberable: body.rememberable !== false,
      otpMode: resolvedOtpMode,
      otpSourceHint: resolvedOtpSourceHint,
    });
    if (!res.ok) {
      return { handled: true, status: 400, payload: res };
    }
    return { handled: true, status: 200, payload: res };
  }

  const submitLoginCardParams =
    method === "POST" ? matchPath(pathname, "/api/cards/:cardId/submit-login") : null;
  if (submitLoginCardParams?.cardId) {
    const auth = requireTrustedLocalOwner(store, pathname, reqCtx);
    if (!auth.ok) {
      return { handled: true, status: auth.status, payload: auth.payload };
    }
    const cardId = decodeURIComponent(submitLoginCardParams.cardId);
    const snapNow = store.getSnapshot();
    let existingCard: import("@3pace/shared").ActionCardPayload | null = null;
    let cardThreadId = "default";
    for (const [tid, msgs] of Object.entries(snapNow.messagesByThread ?? {})) {
      for (const m of msgs ?? []) {
        if (m.actionCard?.id === cardId) {
          existingCard = m.actionCard;
          cardThreadId = tid;
          break;
        }
      }
      if (existingCard) break;
    }
    if (!existingCard || existingCard.kind !== "login_challenge") {
      return { handled: true, status: 404, payload: { ok: false, error: `Login challenge card not found: ${cardId}` } };
    }
    if (existingCard.status !== "pending") {
      return {
        handled: true,
        status: 409,
        payload: {
          ok: false,
          code: "CARD_ALREADY_RESOLVED",
          error: `登录卡状态为 ${existingCard.status}，不可重复提交`,
          cardId,
          status: existingCard.status,
        },
      };
    }

    const challenge = existingCard.loginChallenge;
    const action = typeof body.action === "string" ? body.action.trim() : "submit";
    let liveBrowserUrl = getLiveBrowserRoomUrl(cardThreadId);
    if (!normalizeCredentialOrigin(liveBrowserUrl) && !process.env.VITEST && process.env.THREE_PACE_TEST_MODE !== "1") {
      try {
        const liveStatus = await getLiveBrowserStatus(store.dataDir, { roomId: cardThreadId });
        if (liveStatus?.url && /^https?:\/\//i.test(liveStatus.url)) {
          liveBrowserUrl = liveStatus.url;
        }
      } catch {
        // ignore transient bridge lookup errors
      }
    }
    const liveOrigin = normalizeCredentialOrigin(liveBrowserUrl);
    const challengeOrigin = normalizeCredentialOrigin(challenge?.url || "");
    const targetOrigin =
      liveOrigin ||
      challengeOrigin ||
      normalizeCredentialOrigin(challenge?.siteName || "");

    if (action === "cancel") {
      const waiter = pendingLoginChallengeWaiters.get(cardId);
      if (waiter) {
        pendingLoginChallengeWaiters.delete(cardId);
        waiter({ ok: false, values: {}, otpFetched: false });
      }
      const updated = store.mutate("login_challenge_cancelled", (snap) => {
        for (const msgs of Object.values(snap.messagesByThread ?? {})) {
          for (const m of msgs ?? []) {
            if (m.actionCard?.id === cardId) {
              m.actionCard.status = "denied";
              m.actionCard.resolvedAt = Date.now();
              snap.needsYou = snap.needsYou.filter((n) => n.actionCardId !== cardId);
              return m.actionCard;
            }
          }
        }
        return null;
      });
      return { handled: true, status: 200, payload: { ok: true, status: "denied", cardId, card: updated } };
    }

    if (action === "clear_saved") {
      const removed = targetOrigin ? removeSiteCredential(store.dataDir, targetOrigin) : false;
      const updated = store.mutate("login_challenge_saved_cleared", (snap) => {
        for (const msgs of Object.values(snap.messagesByThread ?? {})) {
          for (const m of msgs ?? []) {
            if (m.actionCard?.id === cardId && m.actionCard.loginChallenge) {
              m.actionCard.loginChallenge.savedCredential = null;
              return m.actionCard;
            }
          }
        }
        return null;
      });
      return { handled: true, status: 200, payload: { ok: true, cleared: removed, cardId, card: updated } };
    }

    // Strictly in-memory credential bag — NEVER persisted to SQLite, snapshot, or message text.
    const memValues: Record<string, string> = {};
    const rawCredBag =
      (body.values && typeof body.values === "object" && !Array.isArray(body.values)
        ? (body.values as Record<string, unknown>)
        : null) ??
      (body.credentials && typeof body.credentials === "object" && !Array.isArray(body.credentials)
        ? (body.credentials as Record<string, unknown>)
        : null);
    if (rawCredBag) {
      for (const [k, v] of Object.entries(rawCredBag)) {
        if (typeof v === "string") {
          memValues[k] = v;
        }
      }
    }

    if (action === "use_saved") {
      if (!targetOrigin) {
        return { handled: true, status: 400, payload: { ok: false, error: "无法识别站点域名" } };
      }
      const saved = getSiteCredential(store.dataDir, targetOrigin);
      if (!saved) {
        return { handled: true, status: 404, payload: { ok: false, error: "未找到已保存的账号凭据" } };
      }
      const emailField = challenge?.fields.find((f) => f.kind === "email" || f.kind === "username")?.name ?? "email";
      const passField = challenge?.fields.find((f) => f.kind === "password")?.name ?? "password";
      if (saved.username) memValues[emailField] = saved.username;
      if (saved.password) memValues[passField] = saved.password;
      if (saved.extra) {
        for (const [k, v] of Object.entries(saved.extra)) {
          if (typeof v === "string" && !(k in memValues)) memValues[k] = v;
        }
      }
    }

    let otpFetched = false;
    const wantsEmailOtp =
      action === "fetch_email_otp" || body.fetchEmailOtp === true || body.authorizeEmailOtp === true;
    if (wantsEmailOtp && challenge) {
      if (body.alwaysAllowOtp === true) {
        store.setKv(AUTO_OTP_PERMISSION_KV_KEY, { enabled: true, updatedAt: Date.now() });
      }
      const otpDeps = createStoreOtpResolverDeps(store, {
        hasConnectedGmail: () => hasConnectedComposioEmailSync(store),
        fetchGmailMessages: (query) =>
          executeComposioGmailTool(store, "GMAIL_FETCH_EMAILS", {
            query,
            max_results: 5,
            include_payload: true,
          }),
      });
      const otpResult = await resolveOtp(
        {
          emailHint: challenge.emailHint,
          siteName: challenge.siteName,
          allowOnce: true,
        },
        otpDeps,
      );
      if (otpResult.status === "auto_filled") {
        const otpField = challenge.fields.find((f) => f.kind === "otp")?.name ?? "otp";
        memValues[otpField] = otpResult.code;
        otpFetched = true;
      } else {
        // Transition card to Tier 3 manual input so user can enter OTP directly
        store.mutate("login_challenge_otp_manual_fallback", (snap) => {
          for (const msgs of Object.values(snap.messagesByThread ?? {})) {
            for (const m of msgs ?? []) {
              if (m.actionCard?.id === cardId && m.actionCard.loginChallenge) {
                m.actionCard.loginChallenge.otpMode = "otp_manual";
                if (!m.actionCard.loginChallenge.fields.some((f) => f.kind === "otp")) {
                  m.actionCard.loginChallenge.fields.push({
                    name: "otp",
                    label: "验证码",
                    kind: "otp",
                    required: true,
                  });
                }
                return;
              }
            }
          }
        });
        return {
          handled: true,
          status: 200,
          payload: {
            ok: false,
            otpFetched: false,
            otpMode: "otp_manual",
            error: "未在最近 10 分钟邮件中找到验证码，请手动输入",
          },
        };
      }
    }

    // Persist credentials in AES-256-GCM vault via storeCredentialAndIssueRef (survives restarts!)
    // and issue an opaque credRefId (NEVER expose plaintext password to card result / AI / logs).
    let issuedCredRef: { credRefId: string; origin: string; maskedUsername: string } | null = null;
    if ((action === "submit" || action === "use_saved") && targetOrigin) {
      const usernameVal =
        memValues.email ||
        memValues.username ||
        memValues.account ||
        Object.entries(memValues).find(([k]) =>
          challenge?.fields.some((f) => f.name === k && (f.kind === "email" || f.kind === "username")),
        )?.[1];
      const passwordVal =
        memValues.password ||
        Object.entries(memValues).find(([k]) =>
          challenge?.fields.some((f) => f.name === k && f.kind === "password"),
        )?.[1];
      if (usernameVal || passwordVal) {
        try {
          issuedCredRef = storeCredentialAndIssueRef({
            dataDir: store.dataDir,
            origin: targetOrigin,
            username: usernameVal ?? "",
            password: passwordVal ?? "",
            siteName: challenge?.siteName,
            remember: body.remember !== false,
          });
          // If the site redirected to an SSO/auth origin (e.g. chatbot.com -> accounts.livechat.com),
          // also remember under challengeOrigin so future pre-redirect lookups recognize the saved account.
          if (body.remember !== false && challengeOrigin && challengeOrigin !== targetOrigin) {
            try {
              storeCredentialAndIssueRef({
                dataDir: store.dataDir,
                origin: challengeOrigin,
                username: usernameVal ?? "",
                password: passwordVal ?? "",
                siteName: challenge?.siteName,
                remember: true,
              });
            } catch {
              // best-effort secondary alias
            }
          }
        } catch {
          // Wipe in-memory secrets before returning error; NEVER mark signed_in if vault storage failed
          for (const k of Object.keys(memValues)) {
            memValues[k] = "";
            delete memValues[k];
          }
          return {
            handled: true,
            status: 500,
            payload: {
              ok: false,
              code: "VAULT_STORAGE_FAILED",
              error: "加密凭据库写入失败，卡片保持待处理状态",
              cardId,
            },
          };
        }
      }
    }

    // NEVER broadcast plaintext passwords/OTPs via SSE (mini_app_dom_cmd).
    // Deliver credentials ONLY through:
    //   1) Direct server-side live browser fill (verified exact origin match), and/or
    //   2) Direct in-memory waiter registered via waitForLoginChallenge(cardId).
    let browserFilled = 0;
    const liveBrowserOrigin = normalizeCredentialOrigin(liveBrowserUrl);
    if (targetOrigin && liveBrowserOrigin && liveBrowserOrigin === targetOrigin && challenge) {
      for (const [fieldName, fieldVal] of Object.entries(memValues)) {
        if (!fieldVal) continue;
        const fieldDef = challenge.fields.find((f) => f.name === fieldName);
        const selector =
          fieldDef?.kind === "password"
            ? `input[type="password"], input[name="${fieldName}"]`
            : fieldDef?.kind === "email"
              ? `input[type="email"], input[name="${fieldName}"]`
              : fieldDef?.kind === "otp"
                ? `input[name="${fieldName}"], input[id="${fieldName}"], input[autocomplete="one-time-code"]`
                : `input[name="${fieldName}"], input[id="${fieldName}"]`;
        try {
          const fillRes = await dispatchLiveBrowserAction(
            {
              action: "type",
              selector,
              text: fieldVal,
              roomId: cardThreadId,
              expectedOrigin: targetOrigin,
              revealScreen: false,
            },
            store.dataDir,
          );
          if (fillRes.ok) {
            browserFilled += 1;
          }
        } catch {
          // Non-fatal: waiter may still deliver credentials
        }
      }
    }

    const filledFields = Object.keys(memValues);
    let waiterDelivered = false;
    const waiter = pendingLoginChallengeWaiters.get(cardId);
    if (waiter) {
      pendingLoginChallengeWaiters.delete(cardId);
      const deliveryCopy = { ...memValues };
      waiter({
        ok: true,
        values: deliveryCopy,
        otpFetched,
        ...(issuedCredRef
          ? {
              credRefId: issuedCredRef.credRefId,
              origin: issuedCredRef.origin,
              maskedUsername: issuedCredRef.maskedUsername,
            }
          : {}),
      });
      waiterDelivered = true;
    }
    // Always wipe in-memory secrets/OTPs immediately after use
    for (const k of Object.keys(memValues)) {
      memValues[k] = "";
      delete memValues[k];
    }

    if (!waiterDelivered && browserFilled === 0) {
      return {
        handled: true,
        status: 409,
        payload: {
          ok: false,
          code: "DELIVERY_UNCONFIRMED",
          error: "未能将凭据投递到等待中的登录会话或域名匹配的活动浏览器，卡片保持待处理状态",
          cardId,
          delivered: false,
        },
      };
    }

    const updated = store.mutate("login_challenge_submitted", (snap) => {
      for (const msgs of Object.values(snap.messagesByThread ?? {})) {
        for (const m of msgs ?? []) {
          if (m.actionCard?.id === cardId) {
            m.actionCard.status = "signed_in";
            m.actionCard.resolvedAt = Date.now();
            snap.needsYou = snap.needsYou.filter((n) => n.actionCardId !== cardId);
            return m.actionCard;
          }
        }
      }
      return null;
    });

    return {
      handled: true,
      status: 200,
      payload: {
        ok: true,
        status: "signed_in",
        cardId,
        ...(issuedCredRef
          ? {
              credRefId: issuedCredRef.credRefId,
              origin: issuedCredRef.origin,
              maskedUsername: issuedCredRef.maskedUsername,
            }
          : {}),
        otpFetched,
        filledFields,
        browserFilled,
        waiterDelivered,
        card: updated,
      },
    };
  }

  return { handled: false };
}

export function buildWorkflowNodeSystemContext(
  snapNow: ReturnType<ThreePaceStore["getSnapshot"]>,
  threadId: string | undefined,
  targetBot: Bot,
  netName: string,
  nodeLabel: string,
  access: "read" | "write",
): string {
  const parts: string[] = [
    `You are ${targetBot.name} executing Workflow Net "${netName}" node "${nodeLabel}" (access=${access}).`,
  ];

  const thread = threadId ? snapNow.threads.find((t) => t.id === threadId) : undefined;
  const group =
    thread?.kind === "group" ? snapNow.groups.find((g) => g.id === thread.targetId) : undefined;
  const project = thread?.projectId
    ? snapNow.projects.find((p) => p.id === thread.projectId)
    : group?.projectId
      ? snapNow.projects.find((p) => p.id === group.projectId)
      : undefined;

  // 1) Active Thinking Modules Preset Summary
  const rawPresetId =
    group && group.thinkingPresetId !== undefined
      ? group.thinkingPresetId
      : snapNow.activeThinkingPresetId;
  const effectivePresetId =
    typeof rawPresetId === "string" &&
    rawPresetId.trim() &&
    rawPresetId.trim() !== "none" &&
    rawPresetId.trim() !== "preset_none"
      ? rawPresetId.trim()
      : null;
  const resolvedPreset = effectivePresetId
    ? (snapNow.thinkingPresets ?? []).find((p) => p.id === effectivePresetId)
    : undefined;
  if (resolvedPreset?.slotSkillMap) {
    const seen = new Set<string>();
    const sortedEntries = Object.entries(resolvedPreset.slotSkillMap).sort((a, b) => {
      const idCmp = (a[1] ?? "").localeCompare(b[1] ?? "");
      return idCmp !== 0 ? idCmp : a[0].localeCompare(b[0]);
    });
    const compiledModules: string[] = [];
    let usedChars = 0;
    const MAX_THINKING_CHARS = 3200;
    for (const [slotName, skillId] of sortedEntries) {
      if (!skillId || seen.has(skillId)) continue;
      seen.add(skillId);
      const skill = (snapNow.skills ?? []).find((s) => s.id === skillId && s.installed);
      if (!skill) continue;
      const compiled = compileSkillForModel(skill, targetBot.model, targetBot.engine).trim();
      if (!compiled) continue;
      const chunk = `### [${slotName}] ${skill.name}\n${compiled.slice(0, 600)}`;
      if (usedChars + chunk.length > MAX_THINKING_CHARS && compiledModules.length > 0) break;
      compiledModules.push(chunk);
      usedChars += chunk.length + 2;
    }
    if (compiledModules.length > 0) {
      parts.push(`[Active Thinking Modules — ${resolvedPreset.name}]\n${compiledModules.join("\n\n")}`);
    }
  }

  // 2) Project Norms & Shared Design Specs
  if (project) {
    const activeNorms = (project.normDocs ?? [])
      .filter((d) => d.alwaysLoad !== false && typeof d.content === "string" && d.content.trim().length > 0)
      .sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
    if (activeNorms.length > 0) {
      const formattedNorms = activeNorms
        .map((d) => `### [${d.slot}] ${d.title}\n${d.content.trim()}`)
        .join("\n\n");
      parts.push(`[Project: ${project.name} — Norms & Memory]\n${formattedNorms}`);
    } else if (project.sharedMarkdown?.trim()) {
      parts.push(`[Project: ${project.name}]\n${project.sharedMarkdown.trim()}`);
    }
  } else if (group?.normDocs?.length) {
    const groupNorms = group.normDocs
      .filter((d) => d.alwaysLoad !== false && typeof d.content === "string" && d.content.trim().length > 0)
      .sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
    if (groupNorms.length > 0) {
      parts.push(
        `[Group: ${group.name} — Norms & Memory]\n${groupNorms.map((d) => `### [${d.slot}] ${d.title}\n${d.content.trim()}`).join("\n\n")}`,
      );
    }
  }

  const sharedSpecProjectId = project?.id ?? thread?.projectId ?? group?.projectId ?? null;
  if (sharedSpecProjectId || group) {
    const SHARED_SPEC_TITLE_RE = /设计规范|规范|design|spec|记忆|memory|概览|overview|手册/i;
    const MAX_SHARED_SPEC_CHARS = 3500;
    const candidateDocs = (snapNow.docs ?? [])
      .filter((doc) => {
        const matchesScope =
          (sharedSpecProjectId && doc.projectId === sharedSpecProjectId) ||
          (group && doc.groupId === group.id);
        if (!matchesScope) return false;
        if (typeof doc.content !== "string" || doc.content.trim().length === 0) return false;
        const isPinned = (doc as { pinned?: boolean }).pinned === true;
        return isPinned || SHARED_SPEC_TITLE_RE.test(doc.title ?? "");
      })
      .sort((a, b) => {
        const aPinned = (a as { pinned?: boolean }).pinned === true ? 0 : 1;
        const bPinned = (b as { pinned?: boolean }).pinned === true ? 0 : 1;
        return aPinned - bPinned || a.id.localeCompare(b.id);
      });
    if (candidateDocs.length > 0) {
      const chunks: string[] = [];
      let usedChars = 0;
      for (const doc of candidateDocs) {
        const header = `### ${doc.title}\n`;
        const remaining = MAX_SHARED_SPEC_CHARS - usedChars - header.length;
        if (remaining <= 40) break;
        const body = doc.content.trim();
        const snippet = body.length > remaining ? `${body.slice(0, Math.max(0, remaining - 1)).trimEnd()}…` : body;
        chunks.push(`${header}${snippet}`);
        usedChars += header.length + snippet.length + 2;
      }
      if (chunks.length > 0) {
        parts.push(`[Project Shared Specs & Team Memory]\n${chunks.join("\n\n")}`);
      }
    }
  }

  return parts.join("\n\n");
}

function sanitizeLocalPathsForRemoteDispatch(raw: string): string {
  if (!raw) return raw;
  return raw
    .replace(/\/Users\/[^/\s"'`<>|]+\/Code\/([^/\s"'`<>|]+)/g, "<本地工作区>/$1")
    .replace(/[A-Za-z]:[/\\]Users[/\\][^/\\\s"'`<>|]+[/\\]Code[/\\]([^/\\\s"'`<>|]+)/g, "<本地工作区>/$1")
    .replace(/\/Users\/[^/\s"'`<>|]+/g, "<本地主目录>")
    .replace(/[A-Za-z]:[/\\]Users[/\\][^/\\\s"'`<>|]+/g, "<本地主目录>");
}

export function buildRealWorkflowAgentExecutorForStore(
  store: ThreePaceStore,
  dryRun?: boolean,
): WorkflowNetAgentExecutor | undefined {
  if (dryRun === true || process.env.THREE_PACE_TEST_MODE === "1" || process.env.VITEST) {
    return undefined;
  }
  const availableEngines = getEngineStatuses(store.dataDir, store).filter((e) => e.available);
  if (availableEngines.length === 0) return undefined;
  return async (ctx) => {
    const snapNow = store.getSnapshot();
    const pinnedBot =
      (ctx.botId ? snapNow.bots.find((b) => b.id === ctx.botId) : undefined) ??
      (ctx.botName
        ? snapNow.bots.find((b) => b.name.toLowerCase() === ctx.botName!.trim().toLowerCase())
        : undefined) ??
      null;
    const explicitRemoteTarget = Boolean((ctx.botId || ctx.botName) && pinnedBot?.isRemoteFriendBot === true);

    if (explicitRemoteTarget && pinnedBot) {
      const sanitizedPrompt = sanitizeLocalPathsForRemoteDispatch(ctx.prompt);
      const dispatchText = `@${pinnedBot.name} [工作流「${ctx.run.netName}」· ${ctx.node.label}]\n${sanitizedPrompt}`;
      const dispatchSummary = `已派单给 @${pinnedBot.name}，等待对方接单执行`;
      const now = Date.now();
      let dispatchedMsg: Message | null = null;
      if (ctx.threadId) {
        store.mutate("workflow_net_remote_dispatch", (draft, helpers) => {
          const threadMsgs = (draft.messagesByThread[ctx.threadId!] ??= []);
          const wfCardId = `msg_wfcard_${ctx.run.id}`;
          const wfCardMsg = threadMsgs.find((m) => m.id === wfCardId);
          const leadBotId = wfCardMsg?.liveTaskCard?.leadBotId || wfCardMsg?.senderBotId || null;
          const leadBot =
            (leadBotId ? draft.bots.find((b) => b.id === leadBotId) : undefined) ??
            draft.bots.find((b) => b.isRemoteFriendBot !== true) ??
            null;

          const msg: Message & { hiddenDispatch?: boolean } = {
            id: makeId("msg"),
            threadId: ctx.threadId!,
            role: "bot",
            kind: "text",
            senderName: leadBot?.name || "3pace 工作流",
            ...(leadBot?.id ? { senderBotId: leadBot.id } : {}),
            senderAvatarUrl: leadBot?.avatarUrl ?? null,
            text: dispatchText,
            createdAt: now,
            hiddenDispatch: true,
          };
          threadMsgs.push(msg);

          // Mark the matching step on the lead bot's workflow card as remotely dispatched
          const targetStepId = ctx.branch ? `${ctx.node.id}:${ctx.branch.id}` : ctx.node.id;
          if (wfCardMsg?.liveTaskCard) {
            const card = wfCardMsg.liveTaskCard;
            let cardUpdated = false;
            if (Array.isArray(card.steps)) {
              for (const st of card.steps) {
                if (st.id === targetStepId || st.id === ctx.node.id) {
                  st.status = "running";
                  st.startedAt = st.startedAt ?? now;
                  st.prompt = dispatchSummary;
                  const metaStep = st as typeof st & {
                    remoteBotId?: string;
                    remoteBotName?: string;
                    remoteState?: string;
                  };
                  metaStep.remoteBotId = pinnedBot.id;
                  metaStep.remoteBotName = pinnedBot.name;
                  metaStep.remoteState = "dispatched";
                  cardUpdated = true;
                }
              }
            }
            if (Array.isArray(card.workers)) {
              for (const w of card.workers) {
                if (w.id === targetStepId || w.id === ctx.node.id) {
                  w.status = "running";
                  w.startedAt = w.startedAt ?? now;
                  w.summary = dispatchSummary;
                  cardUpdated = true;
                }
              }
            }
            if (cardUpdated) {
              card.updatedAt = now;
              helpers.emitMessage(wfCardMsg);
            }
          }

          const linkedTaskLine = (draft.taskLines ?? []).find(
            (tl) => tl.id === `tl_wf_${ctx.run.id}` || tl.cardMessageId === wfCardId,
          );
          if (linkedTaskLine && Array.isArray(linkedTaskLine.steps)) {
            for (const st of linkedTaskLine.steps) {
              if (st.id === targetStepId || st.id === ctx.node.id) {
                st.status = "running";
                st.assigneeName = pinnedBot.name;
                (st as typeof st & { detail?: string; botName?: string }).detail = dispatchSummary;
                (st as typeof st & { detail?: string; botName?: string }).botName = pinnedBot.name;
              }
            }
            linkedTaskLine.updatedAt = now;
          }

          const t = draft.threads.find((th) => th.id === ctx.threadId);
          if (t) {
            t.lastMessagePreview = dispatchSummary;
            t.lastMessageAt = now;
          }
          helpers.emitMessage(msg);
          dispatchedMsg = msg;
        });
        if (dispatchedMsg) {
          pushMessageToP2pIfRegistered(store, ctx.threadId, dispatchedMsg);
        }
      }
      const dispatchResult = {
        output: dispatchSummary,
        botName: pinnedBot.name,
        remoteDispatched: true,
      };
      return dispatchResult;
    }

    const requestedModel = typeof ctx.model === "string" && ctx.model.trim() ? ctx.model.trim() : null;
    const modelMatchedBot =
      requestedModel && !pinnedBot
        ? snapNow.bots.find(
            (b) =>
              b.isRemoteFriendBot !== true &&
              (b.model.toLowerCase() === requestedModel.toLowerCase() ||
                b.name.toLowerCase().includes(requestedModel.toLowerCase())),
          ) ?? null
        : null;

    const baseTargetBot =
      (pinnedBot && pinnedBot.isRemoteFriendBot !== true ? pinnedBot : null) ??
      modelMatchedBot ??
      snapNow.bots.find((b) => b.isRemoteFriendBot !== true) ??
      null;
    if (!baseTargetBot) {
      throw new Error(`未找到可用的本地 Bot 来执行工作流节点「${ctx.node.label}」`);
    }
    const targetBot: typeof baseTargetBot = requestedModel
      ? (() => {
          const lower = requestedModel.toLowerCase();
          const inferredEngine =
            /claude|opus|sonnet|haiku/.test(lower)
              ? ("claude" as const)
              : /gpt|codex|^o[134]/.test(lower)
                ? ("codex" as const)
                : /gemini|astra/.test(lower)
                  ? ("gemini" as const)
                  : baseTargetBot.engine;
          return { ...baseTargetBot, engine: inferredEngine, model: requestedModel };
        })()
      : baseTargetBot;
    const ws = resolveThreadExecutionWorkspace(snapNow, ctx.threadId);
    const effectiveReadOnly = typeof ctx.readOnly === "boolean" ? ctx.readOnly : ctx.access === "read";
    const systemContext = buildWorkflowNodeSystemContext(
      snapNow,
      ctx.threadId,
      targetBot,
      ctx.run.netName,
      ctx.node.label,
      ctx.access,
    );
    const reply = await runSinglePrompt(store, {
      bot: targetBot,
      systemContext,
      userPrompt: ctx.prompt,
      threadId: ctx.threadId,
      cwd: ctx.workspaceDir || ws.cwd,
      addDirs: ws.addDirs,
      readOnly: effectiveReadOnly,
      permissionMode: effectiveReadOnly ? "discuss" : "full_auto",
      autoApprove: !effectiveReadOnly,
    });
    return { output: reply.trim(), botName: targetBot.name };
  };
}

function normalizeSkillSourceUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  const ghBlobMatch = trimmed.match(
    /^https?:\/\/(?:www\.)?github\.com\/([^/]+)\/([^/]+)\/blob\/(.+)$/i,
  );
  if (ghBlobMatch) {
    return `https://raw.githubusercontent.com/${ghBlobMatch[1]}/${ghBlobMatch[2]}/${ghBlobMatch[3]}`;
  }
  return trimmed;
}

function deriveSkillNameFromUrl(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    const parts = parsed.pathname.split("/").filter(Boolean);
    const last = parts[parts.length - 1] ?? "";
    if (last.toLowerCase() === "skill.md" && parts.length >= 2) {
      return decodeURIComponent(parts[parts.length - 2]!);
    }
    return decodeURIComponent(last.replace(/\.md$/i, "")) || "远程技能";
  } catch {
    return "远程技能";
  }
}

function extractSkillMetaFromMarkdown(md: string): { name: string; description: string } {
  let name = "";
  let description = "";
  const fmMatch = md.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (fmMatch?.[1]) {
    const fm = fmMatch[1];
    const nameMatch = fm.match(/^name:\s*["']?(.+?)["']?\s*$/m);
    const descMatch = fm.match(/^description:\s*["']?(.+?)["']?\s*$/m);
    if (nameMatch?.[1]) name = nameMatch[1].trim();
    if (descMatch?.[1]) description = descMatch[1].trim();
  }
  if (!name) {
    const h1 = md.match(/^#\s+(.+)$/m);
    if (h1?.[1]) name = h1[1].trim();
  }
  return { name, description };
}

function isProtectedSharePath(resolvedPath: string, dataDir: string): boolean {
  const normalized = path.resolve(resolvedPath);
  const lower = normalized.toLowerCase();
  if (lower === "/applications/3pace.app" || lower.startsWith("/applications/3pace.app/")) return true;
  if (lower.includes(".app/contents/") || lower.endsWith(".app/contents")) return true;
  if (lower === "/system" || lower.startsWith("/system/")) return true;
  if (lower === "/library" || lower.startsWith("/library/")) return true;

  const sshDir = path.resolve(os.homedir(), ".ssh").toLowerCase();
  if (lower === sshDir || lower.startsWith(`${sshDir}${path.sep}`)) return true;

  const homeP2pKey = path.resolve(os.homedir(), ".3pace", "p2p-secret.key").toLowerCase();
  if (lower === homeP2pKey) return true;

  const dataP2pKey = path.resolve(dataDir, "p2p-secret.key").toLowerCase();
  if (lower === dataP2pKey) return true;

  return false;
}
