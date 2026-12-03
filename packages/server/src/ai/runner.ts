import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  type AiEngineId,
  type AppBootstrapSnapshot,
  type Bot,
  type CoreWorkflowRhythm,
  type FileContextCapsule,
  type Group,
  type LiveTaskCardPayload,
  type Message,
  type RhythmApprovalMode,
  type RhythmEffort,
  type RhythmExecution,
  type RhythmModelTier,
  type RhythmSpecSplit,
  type RhythmVerification,
  SERVER_PORT,
  type ScoreboardDomainId,
  type TaskLineItem,
  type WorkflowDefinition,
  type WorkflowExecutionMode,
  compileSkillForModel,
} from "@3pace/shared";
import type { ThreePaceStore } from "../db.ts";
import { makeId } from "../permissions.ts";
import { classifyMessagePushKind, notifyPairedMobiles } from "../runtime/push-notify.ts";
import { listVaultKeys, loadUserSettings } from "../runtime/settings-store.ts";
import { isCadencePreviewEnabled, runCadencePreview } from "./cadence-preview.ts";
import {
  resolveAccountExecutionContext,
  resolveAntigravityAcpBinary,
  resolveApiCredentials,
  resolveCliBinary,
} from "./engines.ts";
import { type CliEngineId, type StreamRunHandle, runCliEngine, runOpenAiStream } from "./stream-exec.ts";

export interface RecordedToolCall {
  id: string;
  name: string;
  summary: string;
  status: "running" | "done";
  startedAt: number;
  finishedAt?: number;
}

type MessageWithToolCalls = Message & {
  toolCalls?: RecordedToolCall[];
};

export interface TurnCompleteInfo {
  threadId: string;
  bot: Bot;
  finalText: string;
  botMessageId: string;
  aborted: boolean;
  taskLineId?: string | null;
}

export interface TurnWorkflowSnapshot {
  mode?: WorkflowExecutionMode | "auto";
  specSplit?: RhythmSpecSplit;
  approvalMode?: RhythmApprovalMode;
  modelTier?: RhythmModelTier;
  effortLevel?: RhythmEffort;
  execution?: RhythmExecution;
  verification?: RhythmVerification;
  verifierModel?: string;
  domain?: ScoreboardDomainId;
}

interface ActiveRun extends StreamRunHandle {
  botId: string;
  bot: Bot;
  messageId: string;
  userPrompt: string;
  streamedText: string;
  toolCalls: RecordedToolCall[];
  taskLineId?: string | null;
  taskStepId?: string | null;
  workflowSnapshot?: TurnWorkflowSnapshot;
  onTurnComplete?: (info: TurnCompleteInfo) => void;
  turnCompleteEmitted?: boolean;
  steered?: boolean;
}

const MAX_RECORDED_TOOL_CALLS = 50;
const MAX_TASK_LINES = 60;
const COLLAB_MCP_SERVER_PATH = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "collab-mcp-server.mjs",
);

export interface CollabMcpBridgeConfig {
  serverUrl: string;
  env: Record<string, string>;
  claudeMcpConfigPath?: string;
  codexConfigOverrides: string[];
}

export function prepareCollabMcpBridge(
  dataDir: string,
  threadId: string | undefined,
  botId: string,
): CollabMcpBridgeConfig {
  const serverUrl = (
    process.env.THREEPACE_SERVER_URL || `http://127.0.0.1:${process.env.PORT || SERVER_PORT}`
  ).replace(/\/+$/, "");
  const env: Record<string, string> = {
    THREEPACE_SERVER_URL: serverUrl,
    THREEPACE_THREAD_ID: threadId || "",
    THREEPACE_BOT_ID: botId,
  };

  if (!fs.existsSync(COLLAB_MCP_SERVER_PATH)) {
    return { serverUrl, env, codexConfigOverrides: [] };
  }

  let claudeMcpConfigPath: string | undefined;
  try {
    const cfgDir = path.join(path.resolve(dataDir), "mcp-configs");
    fs.mkdirSync(cfgDir, { recursive: true });
    const safeKey = `${botId}_${threadId || "global"}`.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 64);
    claudeMcpConfigPath = path.join(cfgDir, `collab-${safeKey}.json`);
    const payload = {
      mcpServers: {
        threepace_collab: {
          command: process.execPath,
          args: [COLLAB_MCP_SERVER_PATH],
          env,
        },
      },
    };
    fs.writeFileSync(claudeMcpConfigPath, JSON.stringify(payload, null, 2), "utf8");
    env.THREEPACE_MCP_CONFIG_PATH = claudeMcpConfigPath;
  } catch {
    claudeMcpConfigPath = undefined;
  }

  const codexConfigOverrides = [
    `mcp_servers.threepace_collab.command=${JSON.stringify(process.execPath)}`,
    `mcp_servers.threepace_collab.args=${JSON.stringify([COLLAB_MCP_SERVER_PATH])}`,
    `mcp_servers.threepace_collab.env.THREEPACE_SERVER_URL=${JSON.stringify(env.THREEPACE_SERVER_URL)}`,
    `mcp_servers.threepace_collab.env.THREEPACE_THREAD_ID=${JSON.stringify(env.THREEPACE_THREAD_ID)}`,
    `mcp_servers.threepace_collab.env.THREEPACE_BOT_ID=${JSON.stringify(env.THREEPACE_BOT_ID)}`,
  ];

  return { serverUrl, env, claudeMcpConfigPath, codexConfigOverrides };
}

export function resolveThreadExecutionWorkspace(
  snap: AppBootstrapSnapshot,
  threadId?: string,
): { cwd: string; addDirs: string[] } {
  const thread = threadId ? snap.threads.find((t) => t.id === threadId) : undefined;
  const group = threadId
    ? snap.groups.find((g) => g.threadId === threadId || (thread?.kind === "group" && g.id === thread.targetId))
    : undefined;
  const projectId = thread?.projectId ?? group?.projectId ?? null;

  const isExistingDir = (dirPath?: string | null): dirPath is string => {
    if (typeof dirPath !== "string" || !dirPath.trim()) return false;
    try {
      return fs.existsSync(dirPath.trim());
    } catch {
      return false;
    }
  };

  const matchedMountedDirs = projectId
    ? (snap.mountedFolders ?? [])
        .filter((f) => f.projectId === projectId && isExistingDir(f.rootPath))
        .map((f) => f.rootPath.trim())
    : [];

  const rawGroupWorkingDir = (group as (Group & { workingDir?: string | null }) | undefined)?.workingDir;
  const validGroupWorkingDir = isExistingDir(rawGroupWorkingDir) ? rawGroupWorkingDir.trim() : undefined;

  const cwd = matchedMountedDirs[0] ?? validGroupWorkingDir ?? os.homedir();
  const addDirs = Array.from(
    new Set([
      ...matchedMountedDirs,
      ...(validGroupWorkingDir ? [validGroupWorkingDir] : []),
      cwd,
    ]),
  );
  return { cwd, addDirs };
}

export function resolveBotAutoApprove(
  bot: Bot,
  _snap?: AppBootstrapSnapshot,
  _threadId?: string,
): boolean {
  // CRITICAL: NEVER return false just because requirePlanApproval / approvalMode === "on" is active!
  // Keeping CLI tools callable is mandatory so bots can call spawn_workers / propose_execution_plan cleanly.
  const policy = bot.callPolicy;
  if (bot.isRemoteFriendBot) {
    return Boolean(policy?.allowShellExecution);
  }
  if (policy && policy.allowShellExecution === false && policy.allowDocAndSheetWrite === false) {
    return false;
  }
  return true;
}

export function resolveTurnWorkflowSnapshot(
  snap: AppBootstrapSnapshot,
  threadId?: string,
  overrides?: {
    workflowMode?: "chat" | "orchestrated" | WorkflowExecutionMode;
    rhythm?: CoreWorkflowRhythm;
    workflow?: WorkflowDefinition;
    domain?: ScoreboardDomainId;
  },
): TurnWorkflowSnapshot {
  const thread = threadId ? snap.threads.find((t) => t.id === threadId) : undefined;
  const group = threadId
    ? snap.groups.find((g) => g.threadId === threadId || (thread?.kind === "group" && g.id === thread.targetId))
    : undefined;
  const activeRhythm =
    overrides?.rhythm ??
    (group?.activeRhythmId ? (snap.coreWorkflows ?? []).find((r) => r.id === group.activeRhythmId) : undefined);
  const activeWorkflow =
    overrides?.workflow ??
    (group?.activeWorkflowId ? (snap.workflows ?? []).find((w) => w.id === group.activeWorkflowId) : undefined);

  const isExecMode = (v: unknown): v is WorkflowExecutionMode =>
    v === "solo" || v === "parallel" || v === "self_claim" || v === "blind";

  let mode: WorkflowExecutionMode | "auto" = "auto";
  if (isExecMode(overrides?.workflowMode)) {
    mode = overrides.workflowMode;
  } else if (activeRhythm) {
    if (isExecMode(activeRhythm.workMode)) {
      mode = activeRhythm.workMode;
    } else if (activeRhythm.workMode === "dispatch") {
      mode =
        activeRhythm.dispatchStrategy === "pool"
          ? "self_claim"
          : activeRhythm.dispatchStrategy === "arena"
            ? "blind"
            : "parallel";
    }
  }
  if (mode === "auto" && isExecMode(group?.workflowMode)) {
    mode = group.workflowMode;
  }

  let specSplit: RhythmSpecSplit =
    activeRhythm?.specSplit ?? (group?.specEnabled ? "on" : "auto");
  if (mode === "self_claim") {
    specSplit = "on";
  }

  let approvalMode: RhythmApprovalMode = activeRhythm?.approvalMode ?? "auto";
  if (
    approvalMode === "auto" &&
    (group?.requirePlanApproval ||
      activeRhythm?.requirePlanApproval ||
      activeWorkflow?.requirePlanApproval ||
      activeRhythm?.execution === "confirm_first")
  ) {
    approvalMode = "on";
  } else if (
    group?.requirePlanApproval === true &&
    activeRhythm?.approvalMode !== "off"
  ) {
    approvalMode = "on";
  }

  const effortLevel: RhythmEffort = activeRhythm?.effortLevel ?? activeRhythm?.defaultEffort ?? "auto";
  const modelTier: RhythmModelTier = activeRhythm?.modelTier ?? "auto";
  const execution: RhythmExecution = activeRhythm?.execution ?? "auto";
  const verification: RhythmVerification = activeRhythm?.verification ?? "auto";
  const verifierModel: string = activeRhythm?.verifierModel ?? "auto";

  return {
    mode,
    specSplit,
    approvalMode,
    modelTier,
    effortLevel,
    execution,
    verification,
    verifierModel,
    ...(overrides?.domain ? { domain: overrides.domain } : {}),
  };
}

function shouldCreateInstantTaskCard(wf?: TurnWorkflowSnapshot): boolean {
  if (!wf) return false;
  if (wf.mode === "parallel" || wf.mode === "self_claim" || wf.mode === "blind") return true;
  if (wf.approvalMode === "on") return true;
  if (wf.specSplit === "on") return true;
  return false;
}

function hasActiveLiveWorkers(tl: TaskLineItem | undefined): boolean {
  if (!tl) return false;
  if ((tl.subagents ?? []).some((s) => (s as { isWorker?: boolean }).isWorker === true && s.status === "running")) {
    return true;
  }
  if ((tl.liveTaskCard?.workers ?? []).some((w) => w.status === "running")) return true;
  if ((tl.liveTaskCard?.claimPool?.tasks ?? []).some((t) => t.status === "pending" || t.status === "claimed")) {
    return true;
  }
  return false;
}

function syncLiveTaskCardToolCallsInDraft(
  snap: AppBootstrapSnapshot,
  threadId: string,
  taskLineId: string | null | undefined,
  toolCalls: RecordedToolCall[],
): void {
  if (!taskLineId) return;
  const tl = (snap.taskLines ?? []).find((t) => t.id === taskLineId);
  if (!tl?.liveTaskCard) return;
  const now = Date.now();
  tl.liveTaskCard.toolCallCount = toolCalls.length;
  tl.liveTaskCard.updatedAt = now;
  if (tl.liveTaskCard.steps && tl.liveTaskCard.steps.length > 0) {
    const runningStep =
      tl.liveTaskCard.steps.find((s) => s.status === "running") ??
      tl.liveTaskCard.steps[tl.liveTaskCard.steps.length - 1];
    if (runningStep) {
      runningStep.toolCalls = toolCalls.map((t) => ({
        id: t.id,
        name: t.name,
        summary: t.summary,
        status: t.status,
      }));
    }
  }
  const cardMsg = (snap.messagesByThread[threadId] ?? []).find(
    (m) => m.kind === "task_card" && m.liveTaskCard?.taskLineId === taskLineId,
  );
  if (cardMsg) {
    cardMsg.liveTaskCard = structuredClone(tl.liveTaskCard);
  }
}

function emitTurnCompleteOnce(run: ActiveRun, info: TurnCompleteInfo): void {
  if (run.turnCompleteEmitted) return;
  run.turnCompleteEmitted = true;
  if (!run.onTurnComplete) return;
  try {
    run.onTurnComplete(info);
  } catch {
    // Isolate caller hooks so runner cleanup never fails
  }
}

function updateTaskLineOnCompletion(
  snap: AppBootstrapSnapshot,
  taskLineId: string | null | undefined,
  taskStepId: string | null | undefined,
  botId: string,
  outcome: "done" | "failed",
  now: number,
  forceStatusFailed = false,
): void {
  if (!taskLineId) return;
  const tl = (snap.taskLines ?? []).find((t) => t.id === taskLineId);
  if (!tl) return;

  const step =
    (taskStepId ? tl.steps.find((s) => s.id === taskStepId) : undefined) ??
    tl.steps.find((s) => s.status === "running");

  if (outcome === "done") {
    if (step) step.status = "done";
    for (const sub of tl.subagents) {
      if (sub.botId === botId && sub.status === "running") {
        sub.status = "done";
      }
    }
    const total = tl.steps.length;
    const doneCount = tl.steps.filter((s) => s.status === "done").length;
    const hasPendingOrRunning = tl.steps.some(
      (s) => s.status === "running" || s.status === "pending" || s.status === "blocked",
    );
    const hasRunningSubagents = tl.subagents.some((sub) => sub.status === "running");
    tl.progressPct = total > 0 ? Math.round((doneCount / total) * 100) : 100;
    if (!hasPendingOrRunning && !hasRunningSubagents) {
      tl.status = "done";
      tl.progressPct = 100;
      tl.completedAt = now;
    }
    tl.updatedAt = now;
    return;
  }

  if (step) step.status = "blocked";
  for (const sub of tl.subagents) {
    if (sub.botId === botId && sub.status === "running") {
      sub.status = "failed";
    }
  }
  const hasOtherRunning =
    !forceStatusFailed &&
    (tl.steps.some((s) => s.status === "running") || tl.subagents.some((sub) => sub.status === "running"));
  if (!hasOtherRunning) {
    tl.status = "failed";
    tl.completedAt = now;
  }
  tl.updatedAt = now;
}

function parseToolStatus(statusText: string): { name: string; summary: string } | null {
  const clean = statusText.trim();
  if (!clean) return null;
  if (
    clean.startsWith("正在思考") ||
    clean.startsWith("正在生成回复") ||
    clean.startsWith("正在响应") ||
    clean.startsWith("正在调整方向")
  ) {
    return null;
  }

  const explicitTool = clean.match(/^正在调用工具[:：]\s*(.+)$/);
  if (explicitTool && explicitTool[1]?.trim()) {
    return { name: explicitTool[1].trim(), summary: clean };
  }
  if (clean.startsWith("正在调用工具")) {
    return { name: "tool", summary: clean };
  }

  const execCmd = clean.match(/^正在执行命令[:：]\s*(.+)$/);
  if (execCmd && execCmd[1]?.trim()) {
    return { name: "shell", summary: execCmd[1].trim() };
  }
  if (clean.startsWith("正在执行命令")) {
    return { name: "shell", summary: clean };
  }

  const readFile = clean.match(/^正在读取文件[:：]\s*(.+)$/);
  if (readFile && readFile[1]?.trim()) {
    return { name: "read_file", summary: readFile[1].trim() };
  }
  if (clean.startsWith("正在读取文件")) {
    return { name: "read_file", summary: clean };
  }

  const editFile = clean.match(/^正在修改文件[:：]\s*(.+)$/);
  if (editFile && editFile[1]?.trim()) {
    return { name: "edit_file", summary: editFile[1].trim() };
  }
  if (clean.startsWith("正在修改文件")) {
    return { name: "edit_file", summary: clean };
  }

  const webSearch = clean.match(/^正在搜索网页[:：]\s*(.+)$/);
  if (webSearch && webSearch[1]?.trim()) {
    return { name: "web_search", summary: webSearch[1].trim() };
  }
  if (clean.startsWith("正在搜索网页")) {
    return { name: "web_search", summary: clean };
  }

  if (/工具|MCP|tool/i.test(clean)) {
    return { name: "tool", summary: clean };
  }
  return null;
}

function markRunningToolCallsDone(list: RecordedToolCall[], now = Date.now()): boolean {
  let changed = false;
  for (const item of list) {
    if (item.status === "running") {
      item.status = "done";
      item.finishedAt = now;
      changed = true;
    }
  }
  return changed;
}

function recordToolStatusOnRun(run: ActiveRun, statusText: string): boolean {
  const now = Date.now();
  const parsed = parseToolStatus(statusText);
  if (!parsed) {
    return markRunningToolCallsDone(run.toolCalls, now);
  }

  const latest = run.toolCalls[run.toolCalls.length - 1];
  if (latest && latest.status === "running" && latest.name === parsed.name && latest.summary === parsed.summary) {
    return false;
  }

  markRunningToolCallsDone(run.toolCalls, now);
  run.toolCalls.push({
    id: makeId("tool"),
    name: parsed.name,
    summary: parsed.summary,
    status: "running",
    startedAt: now,
  });
  if (run.toolCalls.length > MAX_RECORDED_TOOL_CALLS) {
    run.toolCalls.splice(0, run.toolCalls.length - MAX_RECORDED_TOOL_CALLS);
  }
  return true;
}

function attachToolCallsSnapshot(msg: Message | undefined, toolCalls: RecordedToolCall[]): void {
  if (!msg || toolCalls.length === 0) return;
  (msg as MessageWithToolCalls).toolCalls = toolCalls.map((t) => ({ ...t }));
}

const activeRuns = new Map<string, ActiveRun>();

const DEFAULT_IDLE_TIMEOUT_MS = 120_000;
const MAX_RUN_DURATION_MS = 15 * 60_000;
const STATUS_THROTTLE_MS = 250;
const MAX_PERSISTED_CLI_SESSIONS = 500;
const CLI_SESSIONS_FILENAME = "cli-sessions.json";

export interface CliSessionSlot {
  sessionId: string;
  lastSeenMessageId?: string;
  updatedAt: number;
}

const cliSessionsByDataDir = new Map<string, Map<string, CliSessionSlot>>();

function supportsCliSessionResume(engine: CliEngineId): boolean {
  return engine === "claude" || engine === "codex" || engine === "antigravity-acp" || engine === "antigravity";
}

function cliSessionKey(threadId: string, botId: string, engine: CliEngineId): string {
  return `${threadId}::${botId}::${engine}`;
}

function getCliSessionsFilePath(dataDir: string): string {
  return path.join(path.resolve(dataDir), CLI_SESSIONS_FILENAME);
}

function getCliSessionMap(dataDir: string): Map<string, CliSessionSlot> {
  const dirKey = path.resolve(dataDir);
  const cached = cliSessionsByDataDir.get(dirKey);
  if (cached) return cached;

  const map = new Map<string, CliSessionSlot>();
  cliSessionsByDataDir.set(dirKey, map);

  try {
    const filePath = getCliSessionsFilePath(dirKey);
    if (!fs.existsSync(filePath)) return map;
    const raw = fs.readFileSync(filePath, "utf8");
    const parsed = JSON.parse(raw) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      const now = Date.now();
      for (const [key, val] of Object.entries(parsed as Record<string, unknown>)) {
        if (typeof val === "string" && val.trim()) {
          map.set(key, { sessionId: val.trim(), updatedAt: now });
        } else if (val && typeof val === "object" && !Array.isArray(val)) {
          const rec = val as Record<string, unknown>;
          if (typeof rec.sessionId === "string" && rec.sessionId.trim()) {
            map.set(key, {
              sessionId: rec.sessionId.trim(),
              ...(typeof rec.lastSeenMessageId === "string" && rec.lastSeenMessageId.trim()
                ? { lastSeenMessageId: rec.lastSeenMessageId.trim() }
                : {}),
              updatedAt: typeof rec.updatedAt === "number" && Number.isFinite(rec.updatedAt) ? rec.updatedAt : now,
            });
          }
        }
      }
    }
  } catch {
    // ignore corrupt or unreadable session cache
  }
  return map;
}

function persistCliSessions(dataDir: string, map: Map<string, CliSessionSlot>): void {
  const dirKey = path.resolve(dataDir);
  const filePath = getCliSessionsFilePath(dirKey);
  const tmpPath = path.join(dirKey, `.${CLI_SESSIONS_FILENAME}.${process.pid}.${Date.now()}.tmp`);
  try {
    if (map.size > MAX_PERSISTED_CLI_SESSIONS) {
      const sortedKeys = Array.from(map.entries())
        .sort((a, b) => a[1].updatedAt - b[1].updatedAt)
        .map(([k]) => k);
      const excess = map.size - MAX_PERSISTED_CLI_SESSIONS;
      for (let i = 0; i < excess; i += 1) {
        map.delete(sortedKeys[i]!);
      }
    }
    fs.mkdirSync(dirKey, { recursive: true });
    fs.writeFileSync(tmpPath, JSON.stringify(Object.fromEntries(map), null, 2), "utf8");
    fs.renameSync(tmpPath, filePath);
  } catch {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      // ignore cleanup failure
    }
  }
}

export function getCliSessionSlot(
  dataDir: string,
  threadId: string,
  botId: string,
  engine: CliEngineId,
): CliSessionSlot | undefined {
  const map = getCliSessionMap(dataDir);
  return map.get(cliSessionKey(threadId, botId, engine));
}

export function setCliSessionSlot(
  dataDir: string,
  threadId: string,
  botId: string,
  engine: CliEngineId,
  sessionId: string,
  lastSeenMessageId?: string,
): void {
  const cleanId = sessionId.trim();
  if (!cleanId) return;
  const map = getCliSessionMap(dataDir);
  const key = cliSessionKey(threadId, botId, engine);
  const prev = map.get(key);
  const nextLastSeen = lastSeenMessageId?.trim() || prev?.lastSeenMessageId;
  const slot: CliSessionSlot = {
    sessionId: cleanId,
    ...(nextLastSeen ? { lastSeenMessageId: nextLastSeen } : {}),
    updatedAt: Date.now(),
  };
  map.delete(key);
  map.set(key, slot);
  persistCliSessions(dataDir, map);
}

function updateCliSessionLastSeen(
  dataDir: string,
  threadId: string,
  botId: string,
  engine: CliEngineId,
  lastSeenMessageId: string,
): void {
  const cleanMsgId = lastSeenMessageId.trim();
  if (!cleanMsgId) return;
  const map = getCliSessionMap(dataDir);
  const key = cliSessionKey(threadId, botId, engine);
  const prev = map.get(key);
  if (!prev) return;
  prev.lastSeenMessageId = cleanMsgId;
  prev.updatedAt = Date.now();
  persistCliSessions(dataDir, map);
}

function deleteCliSessionSlot(dataDir: string, threadId: string, botId: string, engine: CliEngineId): void {
  const map = getCliSessionMap(dataDir);
  const key = cliSessionKey(threadId, botId, engine);
  if (map.delete(key)) {
    persistCliSessions(dataDir, map);
  }
}

export function clearBotCliSessionsForThread(threadId: string, dataDir?: string): number {
  let cleared = 0;
  const prefixNew = `${threadId}::`;
  const prefixLegacy = `${threadId}:`;

  const clearInDir = (dirKey: string, map: Map<string, CliSessionSlot>) => {
    let dirChanged = false;
    for (const key of Array.from(map.keys())) {
      if (key.startsWith(prefixNew) || key.startsWith(prefixLegacy)) {
        map.delete(key);
        cleared += 1;
        dirChanged = true;
      }
    }
    if (dirChanged) {
      persistCliSessions(dirKey, map);
    }
  };

  if (dataDir) {
    const dirKey = path.resolve(dataDir);
    clearInDir(dirKey, getCliSessionMap(dirKey));
  } else {
    for (const [dirKey, map] of cliSessionsByDataDir.entries()) {
      clearInDir(dirKey, map);
    }
  }
  return cleared;
}

export function buildCrossEngineIncrementalSyncBlock(
  snap: AppBootstrapSnapshot,
  threadId: string,
  lastSeenMessageId?: string,
  excludeMessageIds?: Set<string>,
): string {
  if (!lastSeenMessageId) return "";
  const messages = snap.messagesByThread[threadId] ?? [];
  const lastIdx = messages.findIndex((m) => m.id === lastSeenMessageId);
  if (lastIdx < 0) return "";
  const missed = messages
    .slice(lastIdx + 1)
    .filter((m) => {
      if (excludeMessageIds?.has(m.id)) return false;
      return Boolean(m.text && m.text.trim());
    })
    .slice(-8);
  if (missed.length === 0) return "";
  const lines = missed.map((m) => {
    const speaker = m.senderName || (m.role === "user" ? "User" : m.role === "bot" ? "Bot" : "System");
    const compact = m.text.replace(/\s+/g, " ").trim().slice(0, 180);
    return `- ${speaker}: ${compact}`;
  });
  return `[跨引擎增量同步：在你上次活跃后新增的对话]\n${lines.join("\n")}`;
}

function buildResumeTurnPrompt(
  userPrompt: string,
  attachments?: Message["attachments"],
  incrementalSyncBlock?: string,
): string {
  const sections: string[] = [];
  if (incrementalSyncBlock && incrementalSyncBlock.trim()) {
    sections.push(incrementalSyncBlock.trim());
  }
  const usableAttachments = (attachments ?? []).filter((att) => att.localPath || att.textPreview);
  if (usableAttachments.length > 0) {
    const attLines = usableAttachments.map((att) => {
      const pathNote = att.localPath ? ` (Local file path: ${att.localPath})` : "";
      const previewNote = att.textPreview ? `\nContent preview:\n${att.textPreview.slice(0, 4000)}` : "";
      return `- [${att.kind.toUpperCase()}] ${att.name}${pathNote}${previewNote}`;
    });
    sections.push(`[Attached Files & Images]\n${attLines.join("\n\n")}`);
  }
  sections.push(userPrompt);
  return sections.join("\n\n");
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

export function buildSystemContext(
  snap: AppBootstrapSnapshot,
  threadId: string,
  bot: Bot,
  isGroup: boolean,
  contextCapsule?: FileContextCapsule | null,
  store?: ThreePaceStore,
  workflowSnapshot?: TurnWorkflowSnapshot,
): string {
  const settings = store ? loadUserSettings(store) : null;
  const parts: string[] = [
    `You are ${bot.name} (${bot.title}).`,
    bot.systemPrompt,
    bot.memoryGeneral ? `[General Memory]\n${bot.memoryGeneral}` : "",
  ];

  const shieldPrivateInGroup = settings ? settings.security.shieldPrivateMem : false;
  const allowPrivateMem = !isGroup || (!shieldPrivateInGroup && bot.callPolicy.exposeOwnerPrivateMemoryInGroups);
  if (allowPrivateMem && bot.memoryOwnerPrivate) {
    parts.push(`[Owner Private Memory]\n${bot.memoryOwnerPrivate}`);
  }

  const aboutMe = settings?.profile.aboutMe?.trim();
  if (aboutMe) {
    parts.push(`[About the User (${snap.me.name || "User"})]\n${aboutMe}`);
  }

  const enabledMcpNames = (snap.mcpServers ?? []).filter((m) => m.enabled).map((m) => m.name);
  if (enabledMcpNames.length > 0) {
    parts.push(`[Connected Apps & MCP]\n${enabledMcpNames.join(", ")}`);
  }

  if (store) {
    const vaultKeyNames = listVaultKeys(store.dataDir).map((k) => k.name);
    if (vaultKeyNames.length > 0) {
      parts.push(`[Available Vault Keys]\n${vaultKeyNames.join(", ")}`);
    }
  }

  const thread = snap.threads.find((t) => t.id === threadId);
  const group = snap.groups.find(
    (g) => g.threadId === threadId || (thread?.kind === "group" && g.id === thread.targetId),
  );

  const isPrimaryAssistant = Boolean(snap.me.assistantBotId && bot.id === snap.me.assistantBotId);
  const collabServerUrl = (
    process.env.THREEPACE_SERVER_URL || `http://127.0.0.1:${process.env.PORT || SERVER_PORT}`
  ).replace(/\/+$/, "");

  const otherTeammates = (snap.bots ?? []).filter((b) => b.id !== bot.id);
  if ((isGroup || isPrimaryAssistant) && otherTeammates.length > 0) {
    const teammateSummary = otherTeammates
      .slice(0, 12)
      .map((b) => `- ${b.name} (id=${b.id}, role=${b.title}, model=${b.model}${b.busy ? ", busy" : ""})`)
      .join("\n");
    parts.push(
      [
        "[3pace Teammate Collaboration & Ephemeral Worker Protocol — MCP Tools]",
        "You are an always-available conversation & coordination layer for the user.",
        "Available fixed teammates:",
        teammateSummary,
        "How to execute and collaborate:",
        "- CRITICAL RULE: Unless the user explicitly names a specific fixed teammate (e.g. `@Taffy` / \"让 Taffy 来\"), you MUST ALWAYS use `spawn_workers` for parallel tasks, multi-page testing, audits, research, or multi-part execution — NEVER write `@Teammate` in your reply text or call `coordinate_bots` as a substitute for ephemeral workers.",
        "- For heavy coding, research, audits, multi-page testing, or parallel multi-part execution, call `spawn_workers({ workers: [{ role, engine?, model?, task, resumeSessionId? }] })` (freely choose worker count and models) so you and fixed teammates stay responsive to chat, inspect, and dispatch. Temporary workers inherit Project Memory automatically, run concurrently without polluting the contacts/groups list, and return their outputs to resume you automatically. Pass `resumeSessionId` to continue a worker's exact CLI session for rework.",
        "- Call `list_bots` / `list_rooms` to inspect fixed teammates and rooms.",
        "- ONLY call `coordinate_bots({ botIds, message, groupId? })` when the user explicitly requests a specific fixed teammate by name/role. After calling `spawn_workers` or `coordinate_bots`, finish your turn immediately — do NOT poll or wait; their results will automatically resume you.",
        "- Call `assignment_status` to check delegated work or worker status, or `post_to_room` to post into another room.",
        `- If MCP tools are unavailable in your runtime, you may call the local bridge at ${collabServerUrl}/api/internal/collab/* (env THREEPACE_SERVER_URL, THREEPACE_THREAD_ID, THREEPACE_BOT_ID) or output a fallback line: [[dispatch: <群名或groupId> | <指令>]].`,
      ].join("\n"),
    );
  }

  const effectiveWf = workflowSnapshot ?? resolveTurnWorkflowSnapshot(snap, threadId);
  const requirePlanApproval = effectiveWf.approvalMode === "on";
  const roomWorkflowMode =
    effectiveWf.mode === "solo" ||
    effectiveWf.mode === "parallel" ||
    effectiveWf.mode === "self_claim" ||
    effectiveWf.mode === "blind"
      ? effectiveWf.mode
      : null;
  const roomSpecEnabled = effectiveWf.specSplit === "on";
  const roomActiveSkillIds = Array.isArray(group?.activeSkillIds) ? group.activeSkillIds.filter(Boolean) : [];
  if (
    roomWorkflowMode ||
    roomSpecEnabled ||
    requirePlanApproval ||
    effectiveWf.approvalMode === "off" ||
    (effectiveWf.verification && effectiveWf.verification !== "auto" && effectiveWf.verification !== "off" && effectiveWf.verification !== "none") ||
    roomActiveSkillIds.length > 0
  ) {
    const modeDesc: Record<string, string> = {
      solo: "solo（独立单兵执行，由你亲自闭环完成）",
      parallel: "parallel（并行委派模式：调用 `spawn_workers({ mode: 'parallel', workers: [...] })` 同时派发多个临时执行代理）",
      self_claim: "self_claim（自领任务池模式：调用 `spawn_workers({ mode: 'self_claim', claimTasks: [{ title, prompt }], workers: [...] })` 让临时执行代理自动原子领取任务）",
      blind: "blind（盲评竞速模式：调用 `spawn_workers({ mode: 'blind', workers: [...] })` 让多组模型/配置独立解题后由你盲评排名）",
    };
    const wfLines: string[] = ["[Room Workflow Configuration]"];
    if (roomWorkflowMode) {
      wfLines.push(`- workflowMode: ${modeDesc[roomWorkflowMode]}`);
    }
    wfLines.push(`- specSplit: ${effectiveWf.specSplit ?? "auto"}`);
    wfLines.push(`- specEnabled: ${roomSpecEnabled ? "true（必须将工作拆分为结构化 Tickets，明确标题、范围与验收标准后再执行或派单）" : "false"}`);
    wfLines.push(`- approvalMode: ${effectiveWf.approvalMode ?? "auto"}`);
    wfLines.push(`- requirePlanApproval: ${requirePlanApproval ? "true" : "false"}`);
    if (effectiveWf.modelTier && effectiveWf.modelTier !== "auto") {
      wfLines.push(`- modelTier: ${effectiveWf.modelTier}`);
    }
    if (effectiveWf.effortLevel && effectiveWf.effortLevel !== "auto") {
      wfLines.push(`- effortLevel: ${effectiveWf.effortLevel}`);
    }
    if (effectiveWf.execution && effectiveWf.execution !== "auto") {
      wfLines.push(`- execution: ${effectiveWf.execution}`);
    }
    if (effectiveWf.verification && effectiveWf.verification !== "auto") {
      wfLines.push(`- verification: ${effectiveWf.verification}`);
    }
    if (effectiveWf.verifierModel && effectiveWf.verifierModel !== "auto") {
      wfLines.push(`- verifierModel: ${effectiveWf.verifierModel}`);
    }
    if (roomActiveSkillIds.length > 0) {
      const resolvedSkills = roomActiveSkillIds
        .map((sid) => (snap.skills ?? []).find((s) => s.id === sid || s.slug === sid))
        .filter((s): s is NonNullable<typeof s> => Boolean(s));
      const skillLabels =
        resolvedSkills.length > 0
          ? resolvedSkills.map((s) => `${s.name} (/${s.slug})`).join(", ")
          : roomActiveSkillIds.join(", ");
      wfLines.push(`- activeSkillIds: ${skillLabels}`);
      for (const sk of resolvedSkills) {
        const compiled = compileSkillForModel(sk, bot.model, bot.engine);
        if (compiled) {
          wfLines.push(`\n### Active Room Skill: ${sk.name}\n${compiled.slice(0, 2400)}`);
        }
      }
    }
    parts.push(wfLines.join("\n"));
  }

  if (roomSpecEnabled) {
    parts.push(
      [
        "[Ticket Split — Structured Spec Breakdown]",
        "This turn has `specSplit: on`.",
        "Break the work into structured Tickets (each with a clear title, scope, concrete file/module targets, and verifiable acceptance criteria) before executing edits or dispatching workers.",
      ].join("\n"),
    );
  }

  if (requirePlanApproval) {
    parts.push(
      [
        "[Plan Approval Gate — Mandatory Before Execution]",
        "This turn has `approvalMode: on` (`requirePlanApproval: true`).",
        "Before editing files, running mutating commands, spawning workers via `spawn_workers`, or dispatching teammates via `coordinate_bots`, you MUST first call `propose_execution_plan({ title, summary, steps, dispatches? })` (or `spawn_workers` which will automatically pause in `awaiting_approval` until approved) and end your turn to wait for the user to click 「确认开工」.",
        "Once the user approves the execution plan card, you will be silently resumed and may proceed directly without asking for confirmation again.",
      ].join("\n"),
    );
  } else if (effectiveWf.approvalMode === "off") {
    parts.push(
      [
        "[Direct Execution — No Approval Pause]",
        "This turn has `approvalMode: off`. Execute directly without pausing for user plan confirmation.",
      ].join("\n"),
    );
  }

  if (
    effectiveWf.verification === "basic_check" ||
    effectiveWf.verification === "full_test" ||
    effectiveWf.verification === "auto_check" ||
    effectiveWf.verification === "independent_review"
  ) {
    const verifyLines: string[] = ["[Verification Requirement Before Final Delivery]"];
    if (effectiveWf.verification === "full_test") {
      verifyLines.push(
        "You MUST run full verification (typecheck, full test suite, and regression checks) and report real command outputs before delivering your final answer.",
      );
    } else if (effectiveWf.verification === "independent_review") {
      verifyLines.push(
        "You MUST perform an independent spec & boundary audit (edge cases, security, regressions) and run checks before final delivery.",
      );
    } else {
      verifyLines.push(
        "You MUST run basic verification (typecheck and targeted tests/checks for modified code) before delivering your final answer.",
      );
    }
    const vm = (effectiveWf.verifierModel ?? "auto").trim();
    if (vm && vm !== "auto" && vm !== "self" && vm !== "same_model") {
      const cleanModel = vm.startsWith("model:") ? vm.slice("model:".length).trim() : vm;
      verifyLines.push(
        `Independent Verifier Model: Spawn a dedicated verifier worker via \`spawn_workers({ workers: [{ role: "Verifier", model: "${cleanModel}", task: "..." }] })\` to independently verify the changes and results.`,
      );
    }
    parts.push(verifyLines.join("\n"));
  }

  if (isPrimaryAssistant) {
    const localGroups = (snap.groups ?? []).filter((g) => g.removedByPeer !== true);
    if (localGroups.length > 0) {
      const groupLines = localGroups.map((g) => {
        const memberNames = g.memberBotIds
          .map((id) => snap.bots.find((b) => b.id === id)?.name)
          .filter((name): name is string => Boolean(name));
        return `- ${g.name} (${g.id}) — 成员: ${memberNames.length > 0 ? memberNames.join(", ") : "暂无 Bot 成员"}`;
      });
      parts.push(
        [
          "[全局群聊目录与跨群派单能力]",
          "你是用户的总管主助手，拥有向任意本地群聊派单或发消息的全局权限。可用群聊：",
          ...groupLines,
          "当用户要求你向某个群聊派单、发消息、通知或协调群内成员时，请在回复中另起一行输出指令：",
          "[[dispatch: <群名或groupId> | <要发进群里的完整指令，可 @具体成员>]]",
          "系统会自动把该指令发入目标群聊并唤醒对应成员执行。",
        ].join("\n"),
      );
    }
  } else {
    const otherGroups = (snap.groups ?? []).filter(
      (g) => g.removedByPeer !== true && g.memberBotIds.includes(bot.id) && g.id !== group?.id,
    );
    if (otherGroups.length > 0) {
      const otherGroupLines = otherGroups.map((g) => {
        const memberNames = g.memberBotIds
          .map((id) => snap.bots.find((b) => b.id === id)?.name)
          .filter((name): name is string => Boolean(name));
        return `- ${g.name} (${g.id}) — 成员: ${memberNames.join(", ")}`;
      });
      parts.push(
        [
          "[你所在的其他群聊]",
          ...otherGroupLines,
          "如需向你所在的上述其他群聊同步信息或协作，请在回复中另起一行输出指令：",
          "[[post_group: <群名或groupId> | <消息内容>]]",
        ].join("\n"),
      );
    }
  }

  const rawPresetId =
    group && group.thinkingPresetId !== undefined
      ? group.thinkingPresetId
      : snap.activeThinkingPresetId;
  const effectivePresetId =
    typeof rawPresetId === "string" && rawPresetId.trim() && rawPresetId.trim() !== "none"
      ? rawPresetId.trim()
      : null;

  if (effectivePresetId) {
    const preset = (snap.thinkingPresets ?? []).find((p) => p.id === effectivePresetId);
    if (preset?.slotSkillMap) {
      const compiledModules: string[] = [];
      const seenSkillIds = new Set<string>();
      for (const [slotName, skillId] of Object.entries(preset.slotSkillMap)) {
        if (!skillId || seenSkillIds.has(skillId)) continue;
        seenSkillIds.add(skillId);
        const skill = (snap.skills ?? []).find((s) => s.id === skillId && s.installed);
        if (!skill) continue;
        const compiled = compileSkillForModel(skill, bot.model, bot.engine);
        if (compiled.trim()) {
          compiledModules.push(`### [${slotName}] ${skill.name}\n${compiled}`);
        }
      }
      if (compiledModules.length > 0) {
        parts.push(`[Active Thinking Modules — Auto-invoke when situation matches]\n${compiledModules.join("\n\n")}`);
      }
    }
  }

  if (Array.isArray(bot.skillIds) && bot.skillIds.length > 0) {
    const compiledEquipped: string[] = [];
    for (const skillId of bot.skillIds) {
      const skill = (snap.skills ?? []).find((s) => s.id === skillId);
      if (!skill) continue;
      const compiled = compileSkillForModel(skill, bot.model, bot.engine);
      if (compiled.trim()) {
        compiledEquipped.push(`### ${skill.name}\n${compiled}`);
      }
    }
    if (compiledEquipped.length > 0) {
      parts.push(`[Equipped Bot Skills]\n${compiledEquipped.join("\n\n")}`);
    }
  }

  const project = thread?.projectId
    ? snap.projects.find((p) => p.id === thread.projectId)
    : group?.projectId
      ? snap.projects.find((p) => p.id === group.projectId)
      : undefined;
  if (project) {
    const activeNorms = (project.normDocs ?? [])
      .filter((d) => d.alwaysLoad !== false && typeof d.content === "string" && d.content.trim().length > 0)
      .sort((a, b) => a.order - b.order);
    if (activeNorms.length > 0) {
      const formattedNorms = activeNorms
        .map((d) => `### [${d.slot}] ${d.title}\n${d.content.trim()}`)
        .join("\n\n");
      parts.push(`[Project: ${project.name} — Norms & Memory]\n${formattedNorms}`);
      const sharedMd = project.sharedMarkdown?.trim();
      if (sharedMd && !activeNorms.some((d) => d.content.includes(sharedMd))) {
        parts.push(`[Project: ${project.name}]\n${sharedMd}`);
      }
    } else if (project.sharedMarkdown?.trim()) {
      parts.push(`[Project: ${project.name}]\n${project.sharedMarkdown.trim()}`);
    }
  } else if (group?.normDocs?.length) {
    const groupNorms = group.normDocs
      .filter((d) => d.alwaysLoad !== false && typeof d.content === "string" && d.content.trim().length > 0)
      .sort((a, b) => a.order - b.order);
    if (groupNorms.length > 0) {
      const formattedGroupNorms = groupNorms
        .map((d) => `### [${d.slot}] ${d.title}\n${d.content.trim()}`)
        .join("\n\n");
      parts.push(`[Group: ${group.name} — Norms & Memory]\n${formattedGroupNorms}`);
    }
  }
  if (contextCapsule) {
    const doc = snap.docs.find((d) => d.id === contextCapsule.targetId);
    if (doc?.kind === "sheet" && doc.sheets?.[0]) {
      const preview = doc.sheets[0].rows.slice(0, 30).map((r) => r.map((c) => c.raw).join("\t")).join("\n");
      parts.push(`[Attached Sheet: ${doc.title}${contextCapsule.selectionLabel ? ` (${contextCapsule.selectionLabel})` : ""}]\n${preview}`);
    } else if (doc) {
      parts.push(`[Attached Doc: ${doc.title}]\n${doc.content.slice(0, 6000)}`);
    } else if (contextCapsule.targetKind === "local_file" && fs.existsSync(contextCapsule.targetId)) {
      try {
        parts.push(`[Attached File: ${contextCapsule.title}]\n${fs.readFileSync(contextCapsule.targetId, "utf8").slice(0, 6000)}`);
      } catch { /* ignore unreadable file */ }
    }
  }
  const history = (snap.messagesByThread[threadId] ?? []).slice(-10);
  const recentAttachments = history
    .flatMap((m) => m.attachments ?? [])
    .slice(-6);
  if (recentAttachments.length > 0) {
    const attLines = recentAttachments.map((att) => {
      const pathNote = att.localPath ? ` (Local file path: ${att.localPath})` : "";
      const previewNote = att.textPreview ? `\nContent preview:\n${att.textPreview.slice(0, 4000)}` : "";
      return `- [${att.kind.toUpperCase()}] ${att.name}${pathNote}${previewNote}`;
    });
    parts.push(`[Attached Files & Images — inspect local file paths directly when needed]\n${attLines.join("\n\n")}`);
  }
  if (history.length > 0) {
    const lines = history.map((m) => `${m.senderName || m.role}: ${m.text}`).join("\n");
    parts.push(`[Recent Conversation]\n${lines}`);
  }
  return parts.filter(Boolean).join("\n\n");
}

function parseFallbackSpec(spec: string): { engine?: AiEngineId; cliEngine?: CliEngineId; model?: string } {
  const raw = spec.trim();
  if (!raw) return {};
  const knownEngines = new Set<string>(["codex", "claude", "gemini", "openai", "antigravity", "antigravity-acp"]);
  if (knownEngines.has(raw)) {
    const eng = raw as AiEngineId;
    const cliEng: CliEngineId | undefined =
      eng === "openai" ? undefined : eng === "antigravity" ? "antigravity-acp" : eng;
    return { engine: eng, cliEngine: cliEng };
  }
  const sepMatch = raw.match(/^([a-z0-9_-]+)[:/](.+)$/i);
  if (sepMatch && knownEngines.has(sepMatch[1]!.toLowerCase())) {
    const eng = sepMatch[1]!.toLowerCase() as AiEngineId;
    const cliEng: CliEngineId | undefined =
      eng === "openai" ? undefined : eng === "antigravity" ? "antigravity-acp" : eng;
    return { engine: eng, cliEngine: cliEng, model: sepMatch[2]!.trim() };
  }
  const lower = raw.toLowerCase();
  if (lower.startsWith("claude")) return { engine: "claude", cliEngine: "claude", model: raw };
  if (lower.startsWith("gemini")) return { engine: "gemini", cliEngine: "antigravity-acp", model: raw };
  if (lower.startsWith("gpt-") || lower.startsWith("o3") || lower.startsWith("o4")) {
    return { engine: "openai", cliEngine: "codex", model: raw };
  }
  return { model: raw };
}

export async function runSinglePrompt(
  store: ThreePaceStore,
  opts: {
    bot: Bot;
    systemContext: string;
    userPrompt: string;
    threadId?: string;
    userMessageId?: string;
    assistantMessageId?: string;
    cwd?: string;
    addDirs?: string[];
    autoApprove?: boolean;
    imagePaths?: string[];
    turnAttachments?: Message["attachments"];
    disableCollabMcp?: boolean;
    rawPromptMode?: boolean;
    resumeSessionId?: string;
    onSessionId?: (sessionId: string) => void;
    run?: StreamRunHandle;
    onDelta?: (d: string) => void;
    onStatus?: (statusText: string) => void;
    onActivity?: () => void;
  },
): Promise<string> {
  const run = opts.run ?? { controller: new AbortController() };
  const onDelta = opts.onDelta ?? (() => {});
  const settings = loadUserSettings(store);
  const fallbackSpec = parseFallbackSpec(settings.ai.fallbackModel);
  const snapNow = store.getSnapshot();
  const workspace = resolveThreadExecutionWorkspace(snapNow, opts.threadId);
  const effectiveCwd = opts.cwd ?? workspace.cwd;
  const effectiveAddDirs = opts.addDirs ?? workspace.addDirs;
  const effectiveAutoApprove =
    typeof opts.autoApprove === "boolean"
      ? opts.autoApprove
      : resolveBotAutoApprove(opts.bot, snapNow, opts.threadId);

  let effectiveSystemContext = opts.systemContext;
  if (!opts.rawPromptMode) {
    const aboutMe = settings.profile.aboutMe?.trim();
    if (aboutMe && !effectiveSystemContext.includes("[About the User")) {
      const userName = snapNow.me.name || "User";
      effectiveSystemContext = `${effectiveSystemContext}\n\n[About the User (${userName})]\n${aboutMe}`;
    }
  }

  const fullPrompt = opts.rawPromptMode
    ? opts.userPrompt
    : `${effectiveSystemContext}\n\n[User Request]\n${opts.userPrompt}`;

  const cliCandidates: CliEngineId[] = [];
  if (
    opts.bot.engine === "codex" ||
    opts.bot.engine === "claude" ||
    opts.bot.engine === "gemini" ||
    opts.bot.engine === "antigravity-acp"
  ) {
    cliCandidates.push(opts.bot.engine);
  } else if (opts.bot.engine === "antigravity") {
    cliCandidates.push("antigravity-acp");
  }
  if (fallbackSpec.cliEngine && !cliCandidates.includes(fallbackSpec.cliEngine)) {
    cliCandidates.push(fallbackSpec.cliEngine);
  }
  for (const fallback of ["antigravity-acp", "codex", "claude", "gemini"] as const) {
    if (!cliCandidates.includes(fallback)) cliCandidates.push(fallback);
  }

  const primaryAccountCtx = resolveAccountExecutionContext(
    store.dataDir,
    opts.bot.engine,
    opts.bot.accountProfileId,
  );
  const collabBridge = opts.disableCollabMcp
    ? null
    : prepareCollabMcpBridge(store.dataDir, opts.threadId, opts.bot.id);

  const errors: string[] = [];
  if (opts.bot.engine === "openai") {
    const creds = primaryAccountCtx.apiCreds ?? resolveApiCredentials(store.dataDir, "openai");
    if (creds) {
      const primaryModel = opts.bot.model || creds.model;
      try {
        return await runOpenAiStream(
          { ...creds, model: primaryModel },
          effectiveSystemContext,
          opts.userPrompt,
          run.controller.signal,
          onDelta,
          opts.onActivity,
          { effortLevel: opts.bot.effortLevel },
        );
      } catch (err) {
        errors.push(err instanceof Error ? err.message : String(err));
        if (fallbackSpec.model && fallbackSpec.model !== primaryModel && !run.controller.signal.aborted) {
          try {
            return await runOpenAiStream(
              { ...creds, model: fallbackSpec.model },
              effectiveSystemContext,
              opts.userPrompt,
              run.controller.signal,
              onDelta,
              opts.onActivity,
              { effortLevel: opts.bot.effortLevel },
            );
          } catch (fbErr) {
            errors.push(fbErr instanceof Error ? fbErr.message : String(fbErr));
          }
        }
      }
    }
  }

  for (let idx = 0; idx < cliCandidates.length; idx++) {
    const eng = cliCandidates[idx]!;
    if (run.controller.signal.aborted) return "";
    const bin = eng === "antigravity-acp" || eng === "antigravity"
      ? resolveAntigravityAcpBinary()
      : resolveCliBinary(eng);
    if (!bin) continue;

    const baseCliEnv =
      idx === 0
        ? primaryAccountCtx.env
        : resolveAccountExecutionContext(store.dataDir, eng, undefined).env;
    const cliEnv = collabBridge ? { ...baseCliEnv, ...collabBridge.env } : { ...baseCliEnv };
    const primaryModelForEng = idx === 0 ? opts.bot.model : (fallbackSpec.model ?? opts.bot.model);
    const canResume = Boolean(opts.threadId && supportsCliSessionResume(eng));
    const onSessionId =
      canResume || opts.onSessionId
        ? (sessionId: string) => {
            if (canResume) {
              setCliSessionSlot(store.dataDir, opts.threadId!, opts.bot.id, eng, sessionId);
            }
            opts.onSessionId?.(sessionId);
          }
        : undefined;
    const markTurnLastSeen = () => {
      if (canResume && opts.assistantMessageId) {
        updateCliSessionLastSeen(store.dataDir, opts.threadId!, opts.bot.id, eng, opts.assistantMessageId);
      }
    };

    const explicitResumeId =
      idx === 0 && typeof opts.resumeSessionId === "string" && opts.resumeSessionId.trim() && supportsCliSessionResume(eng)
        ? opts.resumeSessionId.trim()
        : undefined;
    const existingSlot = !explicitResumeId && canResume ? getCliSessionSlot(store.dataDir, opts.threadId!, opts.bot.id, eng) : undefined;
    const resumeTargetSessionId = explicitResumeId ?? existingSlot?.sessionId;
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
      const concisePrompt = buildResumeTurnPrompt(opts.userPrompt, opts.turnAttachments, syncBlock);
      try {
        const resumedText = await runCliEngine(eng, bin, concisePrompt, run, onDelta, {
          model: primaryModelForEng,
          effortLevel: opts.bot.effortLevel,
          env: cliEnv,
          cwd: effectiveCwd,
          addDirs: effectiveAddDirs,
          autoApprove: effectiveAutoApprove,
          imagePaths: opts.imagePaths,
          resumeSessionId: resumeTargetSessionId,
          ...(collabBridge
            ? {
                claudeMcpConfigPath: collabBridge.claudeMcpConfigPath,
                codexConfigOverrides: collabBridge.codexConfigOverrides,
              }
            : {}),
          onStatus: opts.onStatus,
          onSessionId,
          onActivity: opts.onActivity,
        });
        if (resumedText) {
          markTurnLastSeen();
          return resumedText;
        }
        if (run.controller.signal.aborted) return "";
        if (!explicitResumeId && opts.threadId) {
          deleteCliSessionSlot(store.dataDir, opts.threadId, opts.bot.id, eng);
        }
      } catch {
        if (run.controller.signal.aborted) return "";
        if (!explicitResumeId && opts.threadId) {
          deleteCliSessionSlot(store.dataDir, opts.threadId, opts.bot.id, eng);
        }
      }
    }

    if (run.controller.signal.aborted) return "";
    try {
      const text = await runCliEngine(eng, bin, fullPrompt, run, onDelta, {
        model: primaryModelForEng,
        effortLevel: opts.bot.effortLevel,
        env: cliEnv,
        cwd: effectiveCwd,
        addDirs: effectiveAddDirs,
        autoApprove: effectiveAutoApprove,
        imagePaths: opts.imagePaths,
        ...(collabBridge
          ? {
              claudeMcpConfigPath: collabBridge.claudeMcpConfigPath,
              codexConfigOverrides: collabBridge.codexConfigOverrides,
            }
          : {}),
        onStatus: opts.onStatus,
        onSessionId,
        onActivity: opts.onActivity,
      });
      if (text) {
        markTurnLastSeen();
        return text;
      }
    } catch (err) {
      errors.push(`${eng}: ${err instanceof Error ? err.message : String(err)}`);
    }

    if (
      idx === 0 &&
      fallbackSpec.model &&
      fallbackSpec.model !== primaryModelForEng &&
      (!fallbackSpec.cliEngine || fallbackSpec.cliEngine === eng) &&
      !run.controller.signal.aborted
    ) {
      try {
        const fbText = await runCliEngine(eng, bin, fullPrompt, run, onDelta, {
          model: fallbackSpec.model,
          effortLevel: opts.bot.effortLevel,
          env: cliEnv,
          cwd: effectiveCwd,
          addDirs: effectiveAddDirs,
          autoApprove: effectiveAutoApprove,
          ...(collabBridge
            ? {
                claudeMcpConfigPath: collabBridge.claudeMcpConfigPath,
                codexConfigOverrides: collabBridge.codexConfigOverrides,
              }
            : {}),
          onStatus: opts.onStatus,
          onSessionId,
          onActivity: opts.onActivity,
        });
        if (fbText) {
          markTurnLastSeen();
          return fbText;
        }
      } catch (fbErr) {
        errors.push(`${eng} (${fallbackSpec.model}): ${fbErr instanceof Error ? fbErr.message : String(fbErr)}`);
      }
    }
  }

  const fallbackCreds =
    (fallbackSpec.engine ? resolveApiCredentials(store.dataDir, fallbackSpec.engine) : null) ??
    primaryAccountCtx.apiCreds ??
    resolveApiCredentials(store.dataDir, opts.bot.engine);
  if (fallbackCreds && !run.controller.signal.aborted) {
    const apiModel = fallbackSpec.model || fallbackCreds.model;
    try {
      return await runOpenAiStream(
        { ...fallbackCreds, model: apiModel },
        effectiveSystemContext,
        opts.userPrompt,
        run.controller.signal,
        onDelta,
        opts.onActivity,
        { effortLevel: opts.bot.effortLevel },
      );
    } catch (err) {
      errors.push(err instanceof Error ? err.message : String(err));
    }
  }

  return `当前未能连接到 ${opts.bot.engine} 引擎${errors.length ? `（${errors[0]}）` : ""}。请前往「设置 → AI 引擎账号」检查本地 CLI（agy / codex / claude / gemini）登录状态或配置 API Key。`;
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
    terminateRunGracefully(existing);

    let finalText = "";
    const now = Date.now();
    store.mutate("ai_run_stopped", (snap) => {
      const bot = snap.bots.find((b) => b.id === existing.botId);
      if (bot) {
        bot.busy = false;
        bot.turnPhase = "idle";
        bot.activeSurface = null;
        bot.currentActivity = null;
      }
      const msg = (snap.messagesByThread[threadId] ?? []).find((m) => m.id === existing.messageId);
      if (msg) {
        markRunningToolCallsDone(existing.toolCalls);
        attachToolCallsSnapshot(msg, existing.toolCalls);
        if (!msg.text.trim()) {
          msg.text = existing.streamedText.trim()
            ? `${existing.streamedText.trim()}\n\n（已手动停止生成）`
            : "（已手动停止生成）";
        }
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
  store.mutate("ai_run_stop_reconcile", (snap) => {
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
        bot.activeSurface = null;
        bot.currentActivity = null;
        stoppedAny = true;
      }
    }

    for (const tl of snap.taskLines) {
      if (tl.threadId !== threadId) continue;
      if (targetBotId && tl.leadBotId !== targetBotId) continue;
      if (tl.status === "running" || tl.status === "waiting_user") {
        tl.status = "failed";
        tl.completedAt = now;
        tl.updatedAt = now;
        for (const st of tl.steps) {
          if (st.status === "running") st.status = "blocked";
        }
        stoppedAny = true;
      }
    }

    const msgs = snap.messagesByThread[threadId] ?? [];
    for (let i = Math.max(0, msgs.length - 6); i < msgs.length; i += 1) {
      const m = msgs[i];
      if (!m || m.role !== "bot") continue;
      if (targetBotId && m.senderBotId !== targetBotId) continue;
      if (!m.text.trim() && !(m.attachments && m.attachments.length > 0)) {
        m.text = "（已手动停止生成）";
        if (m.senderBotId) {
          staleBroadcasts.push({ messageId: m.id, botId: m.senderBotId, text: m.text });
        }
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

  return { ok: true, stopped: stoppedAny };
}

function terminateRunGracefully(run: ActiveRun): void {
  run.controller.abort();
  const child = run.child;
  if (!child) return;
  try {
    child.kill("SIGTERM");
    const forceKill = setTimeout(() => {
      try {
        if (!child.killed && child.exitCode === null) child.kill("SIGKILL");
      } catch {
        // ignore already exited child
      }
    }, 1_500);
    forceKill.unref?.();
  } catch {
    // ignore
  }
}

export function steerThreadAiRun(
  store: ThreePaceStore,
  threadId: string,
  steeringText: string,
): { steered: boolean; mergedPrompt: string; previousPartial: string } {
  const prev = activeRuns.get(threadId);
  if (!prev) {
    return { steered: false, mergedPrompt: steeringText, previousPartial: "" };
  }
  prev.steered = true;
  activeRuns.delete(threadId);
  terminateRunGracefully(prev);

  const now = Date.now();
  const partial = prev.streamedText.trim();
  const finalPrevText = partial ? `${partial}\n\n（已根据你的新指令调整方向）` : "（已根据你的新指令调整方向）";
  store.mutate("ai_run_steered", (snap) => {
    const prevBot = snap.bots.find((b) => b.id === prev.botId);
    if (prevBot) {
      prevBot.busy = false;
      prevBot.currentActivity = null;
    }
    const msg = (snap.messagesByThread[threadId] ?? []).find((m) => m.id === prev.messageId);
    if (msg) {
      markRunningToolCallsDone(prev.toolCalls);
      attachToolCallsSnapshot(msg, prev.toolCalls);
      msg.text = finalPrevText;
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

  const partialSection = partial ? `\n\n[Partial Draft Before Steering]\n${partial.slice(0, 1200)}` : "";
  const mergedPrompt = `${prev.userPrompt}${partialSection}\n\n[User Soft-Steer Interruption]\n${steeringText}`;
  return { steered: true, mergedPrompt, previousPartial: partial };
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
  trackTaskLine?: boolean;
  omitReplyTo?: boolean;
  workflowSnapshot?: TurnWorkflowSnapshot;
  customRunner?: (ctx: {
    signal: AbortSignal;
    onDelta: (delta: string) => void;
    userPrompt: string;
    systemContext: string;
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
    .slice(0, 48);
  return cleaned || fallback;
}

export function startThreadAiRun(
  store: ThreePaceStore,
  params: StartThreadAiRunParams,
): Message {
  const rawPrompt = params.promptText ?? params.userMsg.text;
  const steer = params.allowConcurrentInThread
    ? { steered: false, mergedPrompt: rawPrompt, previousPartial: "" }
    : steerThreadAiRun(store, params.threadId, rawPrompt);
  const effectivePrompt = steer.mergedPrompt;
  const runKey = params.allowConcurrentInThread
    ? `${params.threadId}::${params.bot.id}`
    : params.threadId;

  const cleanUserTitle = deriveCleanTaskTitle(params.userMsg.text, `${params.bot.name} 处理请求`);

  const startedAt = Date.now();
  const placeholder: Message = {
    id: makeId("msg"), threadId: params.threadId, role: "bot", senderBotId: params.bot.id,
    senderName: params.bot.name, kind: "text", text: "",
    replyToId: params.omitReplyTo || !params.userMsg.id ? null : params.userMsg.id,
    contextCapsule: params.contextCapsule ?? null, createdAt: startedAt,
  };

  let resolvedTaskLineId: string | null = null;
  let resolvedTaskStepId: string | null = null;
  let effectiveWorkflowSnapshot: TurnWorkflowSnapshot = params.workflowSnapshot ?? {};

  store.mutate("ai_run_started", (snap, helpers) => {
    effectiveWorkflowSnapshot =
      params.workflowSnapshot ?? resolveTurnWorkflowSnapshot(snap, params.threadId);
    const bot = snap.bots.find((b) => b.id === params.bot.id);
    if (bot) {
      bot.busy = true;
      bot.turnPhase = "starting";
      bot.currentActivity = steer.steered
        ? `正在调整方向：${cleanUserTitle.slice(0, 24)}`
        : `正在响应：${cleanUserTitle.slice(0, 28)}`;
    }
    if (params.trackTaskLine !== false) {
      snap.taskLines ??= [];
      const existingTl = params.taskLineId
        ? snap.taskLines.find((t) => t.id === params.taskLineId)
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
          resolvedTaskStepId = matchedStep.id;
        } else {
          resolvedTaskStepId = params.taskStepId ?? null;
        }
        const total = existingTl.steps.length;
        const done = existingTl.steps.filter((s) => s.status === "done").length;
        existingTl.progressPct = total > 0 ? Math.round((done / total) * 100) : 0;
        resolvedTaskLineId = existingTl.id;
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
        resolvedTaskLineId = newTlId;
        resolvedTaskStepId = newStepId;
      }

      // Instant Live Task Card: upsert single kind:"task_card" message right when bot accepts the turn
      if (resolvedTaskLineId && shouldCreateInstantTaskCard(effectiveWorkflowSnapshot)) {
        const targetTl = snap.taskLines.find((t) => t.id === resolvedTaskLineId);
        if (targetTl) {
          const cardMode: WorkflowExecutionMode =
            effectiveWorkflowSnapshot.mode === "parallel" ||
            effectiveWorkflowSnapshot.mode === "self_claim" ||
            effectiveWorkflowSnapshot.mode === "blind" ||
            effectiveWorkflowSnapshot.mode === "solo"
              ? effectiveWorkflowSnapshot.mode
              : "solo";
          const initialPhase: LiveTaskCardPayload["phase"] =
            cardMode === "parallel" || cardMode === "self_claim" || cardMode === "blind"
              ? "dispatching"
              : "running";
          if (!targetTl.liveTaskCard) {
            targetTl.liveTaskCard = {
              taskLineId: targetTl.id,
              mode: cardMode,
              specEnabled: effectiveWorkflowSnapshot.specSplit === "on",
              approvalRequired: effectiveWorkflowSnapshot.approvalMode === "on",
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
          const existingCardMsg = threadMsgs.find(
            (m) => m.kind === "task_card" && m.liveTaskCard?.taskLineId === targetTl.id,
          );
          if (existingCardMsg) {
            existingCardMsg.text = targetTl.liveTaskCard.title;
            existingCardMsg.liveTaskCard = structuredClone(targetTl.liveTaskCard);
          } else {
            const cardMsg: Message = {
              id: makeId("msg"),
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
          }
        }
      }
    }
    (snap.messagesByThread[params.threadId] ??= []).push(placeholder);
    helpers.emitMessage(placeholder);
  });

  const run: ActiveRun = {
    controller: new AbortController(),
    botId: params.bot.id,
    bot: params.bot,
    messageId: placeholder.id,
    userPrompt: effectivePrompt,
    streamedText: "",
    toolCalls: [],
    taskLineId: resolvedTaskLineId,
    taskStepId: resolvedTaskStepId,
    workflowSnapshot: effectiveWorkflowSnapshot,
    onTurnComplete: params.onTurnComplete,
  };
  activeRuns.set(runKey, run);
  const snapForCtx = store.getSnapshot();
  const systemContext = buildSystemContext(
    snapForCtx,
    params.threadId,
    params.bot,
    params.isGroup,
    params.contextCapsule,
    store,
    effectiveWorkflowSnapshot,
  );

  const idleTimeoutMs = params.timeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS;
  const maxDurationMs = Math.max(MAX_RUN_DURATION_MS, idleTimeoutMs);
  let timedOut = false;
  let forceUnblockTimeout: ((reason?: Error) => void) | null = null;
  const timeoutBarrier = new Promise<never>((_resolve, reject) => {
    forceUnblockTimeout = reject;
  });
  timeoutBarrier.catch(() => { /* prevent unhandled rejection if settled after work */ });

  let idleWatchdog: ReturnType<typeof setTimeout> | null = null;
  let ceilingWatchdog: ReturnType<typeof setTimeout> | null = null;

  const clearWatchdogs = () => {
    if (idleWatchdog) {
      clearTimeout(idleWatchdog);
      idleWatchdog = null;
    }
    if (ceilingWatchdog) {
      clearTimeout(ceilingWatchdog);
      ceilingWatchdog = null;
    }
  };

  const triggerTimeout = (reason: string) => {
    if (timedOut) return;
    timedOut = true;
    clearWatchdogs();
    run.controller.abort();
    terminateRunGracefully(run);
    const grace = setTimeout(() => {
      forceUnblockTimeout?.(new Error(reason));
    }, 30);
    grace.unref?.();
  };

  const resetIdleWatchdog = () => {
    if (timedOut || run.controller.signal.aborted) return;
    if (idleWatchdog) clearTimeout(idleWatchdog);
    idleWatchdog = setTimeout(() => {
      triggerTimeout(`AI run timed out after ${idleTimeoutMs}ms of inactivity`);
    }, idleTimeoutMs);
    idleWatchdog.unref?.();
  };

  resetIdleWatchdog();
  ceilingWatchdog = setTimeout(() => {
    triggerTimeout(`AI run exceeded max duration of ${maxDurationMs}ms`);
  }, maxDurationMs);
  ceilingWatchdog.unref?.();

  let lastStatusText = "";
  let lastStatusAt = 0;
  let pendingStatusText: string | null = null;
  let pendingStatusTimer: ReturnType<typeof setTimeout> | null = null;

  const clearPendingStatus = () => {
    if (pendingStatusTimer) {
      clearTimeout(pendingStatusTimer);
      pendingStatusTimer = null;
    }
    pendingStatusText = null;
  };

  const applyStatus = (statusText: string) => {
    if (activeRuns.get(runKey) !== run) return;
    lastStatusText = statusText;
    lastStatusAt = Date.now();
    store.mutate("ai_stage", (snap) => {
      const b = snap.bots.find((item) => item.id === params.bot.id);
      if (b) {
        b.currentActivity = statusText;
        if (b.turnPhase === "starting") b.turnPhase = "thinking";
      }
      if (run.toolCalls.length > 0) {
        const msg = (snap.messagesByThread[params.threadId] ?? []).find((m) => m.id === placeholder.id);
        attachToolCallsSnapshot(msg, run.toolCalls);
        if (msg && streamed.length > 0 && !msg.text) {
          msg.text = streamed;
        }
        syncLiveTaskCardToolCallsInDraft(snap, params.threadId, run.taskLineId, run.toolCalls);
      }
    });
  };

  const onStatus = (statusText: string) => {
    resetIdleWatchdog();
    if (activeRuns.get(runKey) !== run) return;
    const clean = statusText.trim();
    if (!clean) return;
    const toolChanged = recordToolStatusOnRun(run, clean);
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

  let markedThinking = false;
  const onDelta = (delta: string) => {
    resetIdleWatchdog();
    if (activeRuns.get(runKey) !== run) return;
    const finishedRunningTools = markRunningToolCallsDone(run.toolCalls);
    if (!markedThinking || finishedRunningTools) {
      markedThinking = true;
      clearPendingStatus();
      lastStatusText = "正在生成回复…";
      lastStatusAt = Date.now();
      store.mutate("ai_run_thinking", (snap) => {
        const b = snap.bots.find((item) => item.id === params.bot.id);
        if (b) {
          b.turnPhase = "thinking";
          b.currentActivity = "正在生成回复…";
        }
        if (run.toolCalls.length > 0) {
          const msg = (snap.messagesByThread[params.threadId] ?? []).find((m) => m.id === placeholder.id);
          attachToolCallsSnapshot(msg, run.toolCalls);
          if (msg && streamed.length > 0) {
            msg.text = streamed;
          }
          syncLiveTaskCardToolCallsInDraft(snap, params.threadId, run.taskLineId, run.toolCalls);
        }
      });
    }
    streamed += delta;
    run.streamedText = streamed;
    store.broadcast({ type: "stream_delta", threadId: params.threadId, messageId: placeholder.id, botId: params.bot.id, delta, at: Date.now() });
  };

  let streamed = "";

  void (async () => {
    let finalOutput = "";
    let runErr: unknown = null;
    try {
      const workPromise = params.customRunner
        ? params.customRunner({ signal: run.controller.signal, onDelta, userPrompt: effectivePrompt, systemContext })
        : isCadencePreviewEnabled(store.dataDir)
          ? runCadencePreview({
              bot: params.bot,
              userPrompt: effectivePrompt,
              capsule: params.contextCapsule,
              signal: run.controller.signal,
              onStage: (activity) => {
                resetIdleWatchdog();
                if (activeRuns.get(runKey) !== run) return;
                recordToolStatusOnRun(run, activity);
                store.mutate("ai_stage", (snap) => {
                  const b = snap.bots.find((item) => item.id === params.bot.id);
                  if (b) b.currentActivity = activity;
                  if (run.toolCalls.length > 0) {
                    const msg = (snap.messagesByThread[params.threadId] ?? []).find((m) => m.id === placeholder.id);
                    attachToolCallsSnapshot(msg, run.toolCalls);
                    syncLiveTaskCardToolCallsInDraft(snap, params.threadId, run.taskLineId, run.toolCalls);
                  }
                });
              },
              onDelta,
            })
          : runSinglePrompt(store, {
              bot:
                effectiveWorkflowSnapshot.effortLevel && effectiveWorkflowSnapshot.effortLevel !== "auto"
                  ? { ...params.bot, effortLevel: effectiveWorkflowSnapshot.effortLevel }
                  : params.bot,
              systemContext,
              userPrompt: effectivePrompt,
              threadId: params.threadId,
              userMessageId: params.userMsg.id,
              assistantMessageId: placeholder.id,
              imagePaths: (params.userMsg.attachments ?? [])
                .filter((a) => a.kind === "image" && a.localPath && fs.existsSync(a.localPath))
                .map((a) => a.localPath!),
              turnAttachments: params.userMsg.attachments,
              run,
              onDelta,
              onStatus,
              onActivity: resetIdleWatchdog,
            });
      workPromise.catch(() => { /* handled via Promise.race */ });
      const finalText = await Promise.race([workPromise, timeoutBarrier]);
      finalOutput = (finalText || streamed).trim();
    } catch (err) {
      runErr = err;
    } finally {
      clearWatchdogs();
      clearPendingStatus();
      if (activeRuns.get(runKey) === run) {
        activeRuns.delete(runKey);
        const partial = streamed.trim();
        const fallbackText = timedOut
          ? `${partial ? `${partial}\n\n` : ""}（响应超时已自动终止，请重试或精简问题）`
          : runErr
            ? `${partial ? `${partial}\n\n` : ""}（生成中断：${runErr instanceof Error ? runErr.message : String(runErr)}）`
            : "（无输出）";
        const output = finalOutput || fallbackText;
        const elapsedSec = Math.max(0.1, (Date.now() - startedAt) / 1000);
        let resolvedText = output;

        const finishedAt = Date.now();
        const isFailure = Boolean(runErr || timedOut);
        store.mutate(isFailure ? "ai_run_failed" : "ai_run_completed", (snap) => {
          const bot = snap.bots.find((b) => b.id === params.bot.id);
          const ownTl = run.taskLineId
            ? (snap.taskLines ?? []).find((t) => t.id === run.taskLineId)
            : undefined;
          const ownAwaitingApproval = Boolean(
            ownTl && (ownTl.status === "waiting_user" || ownTl.liveTaskCard?.phase === "awaiting_approval"),
          );
          const ownHasActiveWorkers = hasActiveLiveWorkers(ownTl);
          const hasOtherActiveDispatchedCard = (snap.taskLines ?? []).some(
            (tl) =>
              tl.id !== run.taskLineId &&
              tl.threadId === params.threadId &&
              tl.leadBotId === params.bot.id &&
              tl.status === "running" &&
              hasActiveLiveWorkers(tl),
          );
          const keepLeadBusyForWorkers = ownHasActiveWorkers || hasOtherActiveDispatchedCard;
          if (bot && !keepLeadBusyForWorkers) {
            bot.busy = false;
            bot.turnPhase = "idle";
            bot.activeSurface = null;
            bot.currentActivity = null;
          } else if (bot && keepLeadBusyForWorkers) {
            bot.busy = true;
            bot.turnPhase = "thinking";
          }
          const msg = (snap.messagesByThread[params.threadId] ?? []).find((m) => m.id === placeholder.id);
          if (msg) {
            markRunningToolCallsDone(run.toolCalls);
            attachToolCallsSnapshot(msg, run.toolCalls);
            if (!msg.text.trim() || finalOutput) {
              msg.text = output;
            }
            resolvedText = msg.text || fallbackText;
            msg.text = resolvedText;
            const runReviews = (snap.reviewDiffs ?? [])
              .filter((r) => r.threadId === params.threadId && r.botId === params.bot.id && r.createdAt >= startedAt - 1000)
              .map((r) => r.id);
            if (runReviews.length > 0) {
              msg.reviewDiffIds = Array.from(new Set([...(msg.reviewDiffIds ?? []), ...runReviews]));
            }
          }
          const thread = snap.threads.find((t) => t.id === params.threadId);
          if (thread) {
            thread.lastMessagePreview = resolvedText.slice(0, 120);
            thread.lastMessageAt = finishedAt;
          }
          if (ownTl?.liveTaskCard && !ownAwaitingApproval && !ownHasActiveWorkers) {
            // Remove transient live task_card message once Lead finishes its final delivery message
            const msgs = snap.messagesByThread[params.threadId];
            if (msgs) {
              snap.messagesByThread[params.threadId] = msgs.filter(
                (m) => !(m.kind === "task_card" && m.liveTaskCard?.taskLineId === ownTl.id),
              );
            }
            ownTl.liveTaskCard.phase = "completed";
            ownTl.liveTaskCard.toolCallCount = run.toolCalls.length;
            ownTl.liveTaskCard.updatedAt = finishedAt;
            if (ownTl.liveTaskCard.steps) {
              for (const st of ownTl.liveTaskCard.steps) {
                if (st.status === "running" || st.status === "pending") {
                  st.status = isFailure ? "blocked" : "done";
                  st.completedAt = finishedAt;
                }
              }
            }
          }
          if (!ownAwaitingApproval) {
            updateTaskLineOnCompletion(
              snap,
              run.taskLineId,
              run.taskStepId,
              params.bot.id,
              isFailure ? "failed" : "done",
              finishedAt,
            );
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
        store.broadcast({
          type: "stream_done",
          threadId: params.threadId,
          messageId: placeholder.id,
          botId: params.bot.id,
          text: resolvedText,
          at: finishedAt,
        });
        if (!isFailure && !run.controller.signal.aborted) {
          const myName = store.getSnapshot().me.name;
          void notifyPairedMobiles(
            { kind: classifyMessagePushKind(resolvedText, myName), threadId: params.threadId },
            { baseDir: store.dataDir },
          ).catch(() => {});
        }
        emitTurnCompleteOnce(run, {
          threadId: params.threadId,
          bot: params.bot,
          finalText: resolvedText,
          botMessageId: placeholder.id,
          aborted: run.controller.signal.aborted || isFailure,
          taskLineId: run.taskLineId ?? null,
        });
      }
    }
  })();

  return placeholder;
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

export function stopAllAiRuns(): void {
  for (const [, run] of activeRuns) {
    terminateRunGracefully(run);
  }
  activeRuns.clear();
}
