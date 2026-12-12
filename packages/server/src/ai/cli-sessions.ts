import fs from "node:fs";
import path from "node:path";
import type { AppBootstrapSnapshot, Message } from "@3pace/shared";
import type { ThreePaceStore } from "../db.ts";
import type { CliEngineId } from "./stream-exec.ts";

let getActiveRunKeysImpl: () => Iterable<string> = () => [];
let appendBotDebugLogImpl: (botId: string, line: string) => void = () => {};

export function registerCliSessionsHost(hooks: {
  getActiveRunKeys: () => Iterable<string>;
  appendBotDebugLog: (botId: string, line: string) => void;
}): void {
  getActiveRunKeysImpl = hooks.getActiveRunKeys;
  appendBotDebugLogImpl = hooks.appendBotDebugLog;
}

const MAX_PERSISTED_CLI_SESSIONS = 500;
const CLI_SESSIONS_FILENAME = "cli-sessions.json";

export interface CliSessionSlot {
  sessionId: string;
  lastSeenMessageId?: string;
  lastInputTokens?: number;
  updatedAt: number;
}

const cliSessionsByDataDir = new Map<string, Map<string, CliSessionSlot>>();

export function supportsCliSessionResume(engine: CliEngineId): boolean {
  return engine === "claude" || engine === "codex" || engine === "antigravity-acp" || engine === "antigravity" || engine === "grok";
}

export function clearStaleAntigravityCliSessions(
  dataDir: string,
  options?: { currentThreadId?: string },
): number {
  const runningThreadIds = new Set<string>();
  for (const key of getActiveRunKeysImpl()) {
    const tid = key.includes("::") ? key.slice(0, key.indexOf("::")) : key;
    if (tid && tid !== options?.currentThreadId) {
      runningThreadIds.add(tid);
    }
  }
  const map = getCliSessionMap(dataDir);
  let removed = 0;
  for (const key of Array.from(map.keys())) {
    const isAgyKey =
      key.includes("::antigravity-acp") ||
      key.includes("::antigravity::") ||
      key.endsWith("::antigravity");
    if (!isAgyKey) continue;
    const tid = key.includes("::") ? key.slice(0, key.indexOf("::")) : key;
    if (runningThreadIds.has(tid)) continue;
    map.delete(key);
    removed += 1;
  }
  if (removed > 0) {
    persistCliSessions(dataDir, map);
  }
  return removed;
}

export function cliSessionKey(
  threadId: string,
  botId: string,
  engine: CliEngineId,
  accountId?: string | null,
): string {
  const cleanAcc = typeof accountId === "string" ? accountId.trim() : "";
  return cleanAcc ? `${threadId}::${botId}::${engine}::${cleanAcc}` : `${threadId}::${botId}::${engine}`;
}

export function clearBotCliSessions(store: ThreePaceStore, botId: string): number {
  const cleanBotId = botId.trim();
  if (!cleanBotId) return 0;
  const map = getCliSessionMap(store.dataDir);
  let removed = 0;
  for (const key of Array.from(map.keys())) {
    if (key.includes(`::${cleanBotId}::`)) {
      map.delete(key);
      removed += 1;
    }
  }
  if (removed > 0) {
    persistCliSessions(store.dataDir, map);
  }
  appendBotDebugLogImpl(cleanBotId, `[session:reset] cleared ${removed} cached CLI session(s)`);
  return removed;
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
              ...(typeof rec.lastInputTokens === "number" && Number.isFinite(rec.lastInputTokens) && rec.lastInputTokens > 0
                ? { lastInputTokens: Math.round(rec.lastInputTokens) }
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
  accountId?: string | null,
): CliSessionSlot | undefined {
  const map = getCliSessionMap(dataDir);
  const scopedKey = cliSessionKey(threadId, botId, engine, accountId);
  const direct = map.get(scopedKey);
  if (direct) return direct;
  // Clean backward-compatible read fallback ONLY for the default account so switched accounts
  // NEVER reuse the previous account's sessionId.
  const cleanAcc = typeof accountId === "string" ? accountId.trim() : "";
  const defaultId = `default_${engine}`;
  if (cleanAcc === defaultId || (engine === "antigravity-acp" && cleanAcc === "default_antigravity")) {
    return map.get(cliSessionKey(threadId, botId, engine));
  }
  return undefined;
}

export function setCliSessionSlot(
  dataDir: string,
  threadId: string,
  botId: string,
  engine: CliEngineId,
  sessionId: string,
  lastSeenMessageId?: string,
  accountId?: string | null,
): void {
  const cleanId = sessionId.trim();
  if (!cleanId) return;
  const map = getCliSessionMap(dataDir);
  const key = cliSessionKey(threadId, botId, engine, accountId);
  const prev = map.get(key);
  const nextLastSeen = lastSeenMessageId?.trim() || prev?.lastSeenMessageId;
  const slot: CliSessionSlot = {
    sessionId: cleanId,
    ...(nextLastSeen ? { lastSeenMessageId: nextLastSeen } : {}),
    ...(typeof prev?.lastInputTokens === "number" && prev.lastInputTokens > 0
      ? { lastInputTokens: prev.lastInputTokens }
      : {}),
    updatedAt: Date.now(),
  };
  map.delete(key);
  map.set(key, slot);
  persistCliSessions(dataDir, map);
}

export function updateCliSessionLastSeen(
  dataDir: string,
  threadId: string,
  botId: string,
  engine: CliEngineId,
  lastSeenMessageId?: string,
  accountId?: string | null,
  lastInputTokens?: number,
): void {
  const cleanMsgId = typeof lastSeenMessageId === "string" ? lastSeenMessageId.trim() : "";
  const validTokens =
    typeof lastInputTokens === "number" && Number.isFinite(lastInputTokens) && lastInputTokens > 0
      ? Math.round(lastInputTokens)
      : undefined;
  if (!cleanMsgId && validTokens === undefined) return;
  const map = getCliSessionMap(dataDir);
  const key = cliSessionKey(threadId, botId, engine, accountId);
  const prev = map.get(key);
  if (!prev) return;
  if (cleanMsgId) {
    prev.lastSeenMessageId = cleanMsgId;
  }
  if (validTokens !== undefined) {
    prev.lastInputTokens = validTokens;
  }
  prev.updatedAt = Date.now();
  persistCliSessions(dataDir, map);
}

export function deleteCliSessionSlot(
  dataDir: string,
  threadId: string,
  botId: string,
  engine: CliEngineId,
  accountId?: string | null,
): void {
  const map = getCliSessionMap(dataDir);
  const key = cliSessionKey(threadId, botId, engine, accountId);
  if (map.delete(key)) {
    persistCliSessions(dataDir, map);
  }
}

export function clearCliSessionSlot(
  dataDir: string,
  threadId: string,
  botId: string,
  engine: CliEngineId,
  accountId?: string | null,
): void {
  deleteCliSessionSlot(dataDir, threadId, botId, engine, accountId);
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

export function buildResumeTurnPrompt(
  userPrompt: string,
  attachments?: Message["attachments"],
  incrementalSyncBlock?: string,
  dynamicTurnContext?: string,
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
  if (dynamicTurnContext && dynamicTurnContext.trim()) {
    sections.push(dynamicTurnContext.trim());
  }
  return sections.join("\n\n");
}
