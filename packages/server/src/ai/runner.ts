import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  type AiEngineId,
  type AppBootstrapSnapshot,
  type Bot,
  type FileContextCapsule,
  type Group,
  type Message,
  type TaskLineItem,
  compileSkillForModel,
} from "@3pace/shared";
import type { ThreePaceStore } from "../db.ts";
import { makeId } from "../permissions.ts";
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

interface ActiveRun extends StreamRunHandle {
  botId: string;
  bot: Bot;
  messageId: string;
  userPrompt: string;
  streamedText: string;
  toolCalls: RecordedToolCall[];
  taskLineId?: string | null;
  taskStepId?: string | null;
  onTurnComplete?: (info: TurnCompleteInfo) => void;
  turnCompleteEmitted?: boolean;
  steered?: boolean;
}

const MAX_RECORDED_TOOL_CALLS = 50;
const MAX_TASK_LINES = 60;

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

export function resolveBotAutoApprove(bot: Bot): boolean {
  return Boolean(bot.callPolicy?.allowShellExecution || bot.callPolicy?.allowDocAndSheetWrite);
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
const CLI_SESSIONS_FILE = path.join(os.homedir(), ".3pace", "cli-sessions.json");

const cliSessions = new Map<string, string>();
let cliSessionsLoaded = false;

function isTestMode(): boolean {
  return Boolean(
    process.env.VITEST ||
    process.env.NODE_ENV === "test" ||
    process.env.THREEPACE_TEST === "1",
  );
}

function supportsCliSessionResume(engine: CliEngineId): boolean {
  return engine === "claude" || engine === "codex" || engine === "antigravity-acp" || engine === "antigravity";
}

function cliSessionKey(threadId: string, botId: string, engine: CliEngineId): string {
  return `${threadId}:${botId}:${engine}`;
}

function ensureCliSessionsLoaded(): void {
  if (cliSessionsLoaded) return;
  cliSessionsLoaded = true;
  if (isTestMode()) return;
  try {
    if (!fs.existsSync(CLI_SESSIONS_FILE)) return;
    const raw = fs.readFileSync(CLI_SESSIONS_FILE, "utf8");
    const parsed = JSON.parse(raw) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      for (const [key, val] of Object.entries(parsed as Record<string, unknown>)) {
        if (typeof val === "string" && val.trim()) {
          cliSessions.set(key, val.trim());
        }
      }
    }
  } catch {
    // ignore corrupt or unreadable session cache
  }
}

function persistCliSessions(): void {
  if (isTestMode()) return;
  try {
    while (cliSessions.size > MAX_PERSISTED_CLI_SESSIONS) {
      const oldestKey = cliSessions.keys().next().value;
      if (oldestKey === undefined) break;
      cliSessions.delete(oldestKey);
    }
    fs.mkdirSync(path.dirname(CLI_SESSIONS_FILE), { recursive: true });
    fs.writeFileSync(CLI_SESSIONS_FILE, JSON.stringify(Object.fromEntries(cliSessions), null, 2), "utf8");
  } catch {
    // ignore persistence failures
  }
}

function getCliSession(threadId: string, botId: string, engine: CliEngineId): string | undefined {
  ensureCliSessionsLoaded();
  return cliSessions.get(cliSessionKey(threadId, botId, engine));
}

function setCliSession(threadId: string, botId: string, engine: CliEngineId, sessionId: string): void {
  const cleanId = sessionId.trim();
  if (!cleanId) return;
  ensureCliSessionsLoaded();
  const key = cliSessionKey(threadId, botId, engine);
  if (cliSessions.get(key) === cleanId) return;
  cliSessions.delete(key);
  cliSessions.set(key, cleanId);
  persistCliSessions();
}

function deleteCliSession(threadId: string, botId: string, engine: CliEngineId): void {
  ensureCliSessionsLoaded();
  const key = cliSessionKey(threadId, botId, engine);
  if (cliSessions.delete(key)) {
    persistCliSessions();
  }
}

function buildResumeTurnPrompt(userPrompt: string, attachments?: Message["attachments"]): string {
  const usableAttachments = (attachments ?? []).filter((att) => att.localPath || att.textPreview);
  if (usableAttachments.length === 0) return userPrompt;
  const attLines = usableAttachments.map((att) => {
    const pathNote = att.localPath ? ` (Local file path: ${att.localPath})` : "";
    const previewNote = att.textPreview ? `\nContent preview:\n${att.textPreview.slice(0, 4000)}` : "";
    return `- [${att.kind.toUpperCase()}] ${att.name}${pathNote}${previewNote}`;
  });
  return `[Attached Files & Images]\n${attLines.join("\n\n")}\n\n${userPrompt}`;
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

export function buildSystemContext(
  snap: AppBootstrapSnapshot,
  threadId: string,
  bot: Bot,
  isGroup: boolean,
  contextCapsule?: FileContextCapsule | null,
  store?: ThreePaceStore,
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
    cwd?: string;
    addDirs?: string[];
    autoApprove?: boolean;
    imagePaths?: string[];
    turnAttachments?: Message["attachments"];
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
    typeof opts.autoApprove === "boolean" ? opts.autoApprove : resolveBotAutoApprove(opts.bot);

  let effectiveSystemContext = opts.systemContext;
  const aboutMe = settings.profile.aboutMe?.trim();
  if (aboutMe && !effectiveSystemContext.includes("[About the User")) {
    const userName = snapNow.me.name || "User";
    effectiveSystemContext = `${effectiveSystemContext}\n\n[About the User (${userName})]\n${aboutMe}`;
  }

  const fullPrompt = `${effectiveSystemContext}\n\n[User Request]\n${opts.userPrompt}`;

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

    const cliEnv =
      idx === 0
        ? primaryAccountCtx.env
        : resolveAccountExecutionContext(store.dataDir, eng, undefined).env;
    const primaryModelForEng = idx === 0 ? opts.bot.model : (fallbackSpec.model ?? opts.bot.model);
    const canResume = Boolean(opts.threadId && supportsCliSessionResume(eng));
    const onSessionId = canResume
      ? (sessionId: string) => setCliSession(opts.threadId!, opts.bot.id, eng, sessionId)
      : undefined;

    const existingSessionId = canResume ? getCliSession(opts.threadId!, opts.bot.id, eng) : undefined;
    if (existingSessionId && !run.controller.signal.aborted) {
      const concisePrompt = buildResumeTurnPrompt(opts.userPrompt, opts.turnAttachments);
      try {
        const resumedText = await runCliEngine(eng, bin, concisePrompt, run, onDelta, {
          model: primaryModelForEng,
          env: cliEnv,
          cwd: effectiveCwd,
          addDirs: effectiveAddDirs,
          autoApprove: effectiveAutoApprove,
          imagePaths: opts.imagePaths,
          resumeSessionId: existingSessionId,
          onStatus: opts.onStatus,
          onSessionId,
          onActivity: opts.onActivity,
        });
        if (resumedText) return resumedText;
        if (run.controller.signal.aborted) return "";
        deleteCliSession(opts.threadId!, opts.bot.id, eng);
      } catch {
        if (run.controller.signal.aborted) return "";
        deleteCliSession(opts.threadId!, opts.bot.id, eng);
      }
    }

    if (run.controller.signal.aborted) return "";
    try {
      const text = await runCliEngine(eng, bin, fullPrompt, run, onDelta, {
        model: primaryModelForEng,
        env: cliEnv,
        cwd: effectiveCwd,
        addDirs: effectiveAddDirs,
        autoApprove: effectiveAutoApprove,
        imagePaths: opts.imagePaths,
        onStatus: opts.onStatus,
        onSessionId,
        onActivity: opts.onActivity,
      });
      if (text) return text;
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
          env: cliEnv,
          cwd: effectiveCwd,
          addDirs: effectiveAddDirs,
          autoApprove: effectiveAutoApprove,
          onStatus: opts.onStatus,
          onSessionId,
          onActivity: opts.onActivity,
        });
        if (fbText) return fbText;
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
      );
    } catch (err) {
      errors.push(err instanceof Error ? err.message : String(err));
    }
  }

  return `当前未能连接到 ${opts.bot.engine} 引擎${errors.length ? `（${errors[0]}）` : ""}。请前往「设置 → AI 引擎账号」检查本地 CLI（agy / codex / claude / gemini）登录状态或配置 API Key。`;
}

export function stopThreadAiRun(store: ThreePaceStore, threadId: string): { ok: boolean; stopped: boolean } {
  const matchingEntries: Array<[string, ActiveRun]> = [];
  for (const [key, run] of activeRuns.entries()) {
    if (key === threadId || key.startsWith(`${threadId}::`)) {
      matchingEntries.push([key, run]);
    }
  }
  if (matchingEntries.length === 0) return { ok: true, stopped: false };

  for (const [key, existing] of matchingEntries) {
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
  return { ok: true, stopped: true };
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
  isGroup: boolean;
  contextCapsule?: FileContextCapsule | null;
  timeoutMs?: number;
  allowConcurrentInThread?: boolean;
  taskLineId?: string | null;
  taskStepId?: string | null;
  trackTaskLine?: boolean;
  customRunner?: (ctx: {
    signal: AbortSignal;
    onDelta: (delta: string) => void;
    userPrompt: string;
    systemContext: string;
  }) => Promise<string>;
  onTurnComplete?: (info: TurnCompleteInfo) => void;
}

export function startThreadAiRun(
  store: ThreePaceStore,
  params: StartThreadAiRunParams,
): Message {
  const steer = params.allowConcurrentInThread
    ? { steered: false, mergedPrompt: params.userMsg.text, previousPartial: "" }
    : steerThreadAiRun(store, params.threadId, params.userMsg.text);
  const effectivePrompt = steer.mergedPrompt;
  const runKey = params.allowConcurrentInThread
    ? `${params.threadId}::${params.bot.id}`
    : params.threadId;

  const startedAt = Date.now();
  const placeholder: Message = {
    id: makeId("msg"), threadId: params.threadId, role: "bot", senderBotId: params.bot.id,
    senderName: params.bot.name, kind: "text", text: "", replyToId: params.userMsg.id,
    contextCapsule: params.contextCapsule ?? null, createdAt: startedAt,
  };

  let resolvedTaskLineId: string | null = null;
  let resolvedTaskStepId: string | null = null;

  store.mutate("ai_run_started", (snap, helpers) => {
    const bot = snap.bots.find((b) => b.id === params.bot.id);
    if (bot) {
      bot.busy = true;
      bot.turnPhase = "starting";
      bot.currentActivity = steer.steered
        ? `正在调整方向：${params.userMsg.text.slice(0, 24)}`
        : `正在响应：${params.userMsg.text.slice(0, 28)}`;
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
        const cleanTitle = params.userMsg.text
          .replace(/^\[[^\]]+\][^\n]*\n*/gm, "")
          .replace(/\s+/g, " ")
          .trim()
          .slice(0, 44);
        const taskTitle = cleanTitle || `${params.bot.name} 处理请求`;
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
              title: `${params.bot.name} · ${taskTitle.slice(0, 32)}`,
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
    onTurnComplete: params.onTurnComplete,
  };
  activeRuns.set(runKey, run);
  const snapForCtx = store.getSnapshot();
  const systemContext = buildSystemContext(snapForCtx, params.threadId, params.bot, params.isGroup, params.contextCapsule, store);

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
                  }
                });
              },
              onDelta,
            })
          : runSinglePrompt(store, {
              bot: params.bot,
              systemContext,
              userPrompt: effectivePrompt,
              threadId: params.threadId,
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
          if (bot) {
            bot.busy = false;
            bot.turnPhase = "idle";
            bot.activeSurface = null;
            bot.currentActivity = null;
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
          updateTaskLineOnCompletion(
            snap,
            run.taskLineId,
            run.taskStepId,
            params.bot.id,
            isFailure ? "failed" : "done",
            finishedAt,
          );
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
