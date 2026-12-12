import { type AppBootstrapSnapshot, type Bot, type DocKind, type Message, type MessageDocRef, type RemoteBotRuntimeSnapshot, type RhythmApprovalMode, type RhythmDesignFirst, type RhythmEffort, type RhythmExecution, type RhythmModelTier, type RhythmSpecSplit, type RhythmVerification, type ScoreboardDomainId, type ThinkingModulePreset, type WorkflowExecutionMode, type WorkflowTopMode } from "@3pace/shared";
import type { P2pBotTurnStatusStep, P2pBotTurnStatusToolCall } from "../chat/p2p-bridge.ts";
import type { ThreePaceStore } from "../db.ts";
import { getActiveKernelBridge, type BridgeTurnEndOptions } from "../kernel-bridge.ts";
import { type LlmTokenUsage, type StreamRunHandle, killChildProcessGroup } from "./stream-exec.ts";
import { resolveActiveTurnPid } from "./turn-runtime.ts";
import { attachToolCallsSnapshot, emitTurnCompleteOnce, finalizeMessageLiveTaskCard, markRunningToolCallsDone, sweepMessageRunningToolCalls, updateTaskLineOnCompletion } from "./workflow-mirror.ts";
import { registerCliSessionsHost } from "./cli-sessions.ts";
import { registerPromptContextHost } from "./prompt-context.ts";
import { registerAgenticToolsHost } from "./agentic-tools.ts";

export interface RunControlHost {
  pushMessageToP2pIfRegistered: (store: ThreePaceStore, threadId: string, msg: Message) => void;
  abortTaskLineWorkers: (taskLineId: string) => void;
  removeTaskNeedsYouInDraft: (snap: AppBootstrapSnapshot, taskLineId: string) => void;
}

let runControlHost: Partial<RunControlHost> = {};

export function registerRunControlHost(hooks: Partial<RunControlHost>): void {
  runControlHost = { ...runControlHost, ...hooks };
}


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


export function endKernelTurnForRun(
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

export const P2P_KEEPALIVE_INTERVAL_MS = 30_000;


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

export const activeBotTurnMeta = new Map<string, ActiveBotTurnMeta>();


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


export function syncActiveBotTurnMetaTools(botId: string, toolCalls: RecordedToolCall[]): void {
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


export function attachDocRefsSnapshot(msg: Message | undefined, docRefs: MessageDocRef[]): void {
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
    runControlHost.pushMessageToP2pIfRegistered?.(store, threadId, snapshotCopy);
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
      runControlHost.pushMessageToP2pIfRegistered?.(store, entry.threadId, entry.latestMsg);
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



export const activeRuns = new Map<string, ActiveRun>();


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


export const STARTUP_WATCHDOG_MS = 120_000;

export const DM_BURST_STEER_WINDOW_MS = 8_000;

export const DM_BURST_DEDUPE_WINDOW_MS = 15_000;


interface CompletedDmTurnRecord {
  completedAt: number;
  seenUserMsgIds: Set<string>;
  latestSeenUserCreatedAt: number;
  botMessageId: string;
}


export const lastCompletedDmTurnByKey = new Map<string, CompletedDmTurnRecord>();


export const MAX_RUN_DURATION_MS = 15 * 60_000;

export const STATUS_THROTTLE_MS = 500;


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


export function isEmptyFinalizedBotMessage(msg: Message): boolean {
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
        runControlHost.abortTaskLineWorkers?.(tl.id);
        runControlHost.removeTaskNeedsYouInDraft?.(snap, tl.id);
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


export function terminateRunGracefully(run: ActiveRun): void {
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


export function stopAllAiRuns(): void {
  for (const [, run] of activeRuns) {
    terminateRunGracefully(run);
    endKernelTurnForRun(run.kernelStore, run, { state: "cancelled", replyMessageId: run.messageId });
  }
  activeRuns.clear();
  activeBotTurnMeta.clear();
}
