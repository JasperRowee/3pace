import type { AppBootstrapSnapshot, Bot, Message, ThreadSummary } from "@3pace/shared";
import type { LlmTokenUsage, StreamRunHandle } from "./stream-exec.ts";

/**
 * Deep Module: TurnRuntime
 *
 * Encapsulates turn-level execution liveness, OS child PID tracking, read-only CLI
 * `--resume` bloat protection, and interactive (`proposed` / `awaiting_approval`)
 * workflow card preservation across turn completion.
 */

export const READ_ONLY_RESUME_TOKEN_CEILING = 220_000;
export const DEFAULT_THINKING_HEARTBEAT_INTERVAL_MS = 10_000;

export interface TurnRuntimeMetaTarget {
  pid?: number | null;
  currentActivity?: string | null;
}

export interface CreatePidTrackerOptions {
  run?: StreamRunHandle | null;
  getMeta?: () => TurnRuntimeMetaTarget | undefined;
  onPidChange?: (pid: number | null) => void;
}

/**
 * Creates a Unified `onSpawnPid` callback that keeps `run.pid` and `activeBotTurnMeta.pid`
 * synchronized with the real spawned OS child PID (and clears `null` on exit).
 */
export function createTurnPidTracker(
  opts: CreatePidTrackerOptions,
): (pid: number | null) => void {
  return (rawPid: number | null) => {
    const normalizedPid =
      typeof rawPid === "number" && Number.isInteger(rawPid) && rawPid > 0 ? rawPid : null;
    if (opts.run) {
      opts.run.pid = normalizedPid;
    }
    const meta = opts.getMeta?.();
    if (meta) {
      meta.pid = normalizedPid;
    }
    opts.onPidChange?.(normalizedPid);
  };
}

/**
 * Resolves the live OS child PID for an active bot turn from either `StreamRunHandle`
 * (`run.pid` / `run.child.pid`) or `activeBotTurnMeta.pid`.
 */
export function resolveActiveTurnPid(
  run?: {
    pid?: number | null;
    child?: {
      pid?: number;
      killed?: boolean;
      exitCode?: number | null;
      signalCode?: NodeJS.Signals | null;
    };
  } | null,
  meta?: { pid?: number | null } | null,
): number | null {
  if (typeof run?.pid === "number" && run.pid > 0) {
    return run.pid;
  }
  const child = run?.child;
  if (
    child &&
    typeof child.pid === "number" &&
    child.pid > 0 &&
    !child.killed &&
    child.exitCode === null &&
    (child.signalCode === undefined || child.signalCode === null)
  ) {
    return child.pid;
  }
  if (typeof meta?.pid === "number" && meta.pid > 0) {
    return meta.pid;
  }
  return null;
}

export interface ThinkingHeartbeatStorePort {
  readonly isClosed?: boolean;
  getSnapshotReadOnly(): Readonly<AppBootstrapSnapshot>;
  patchBotEntityFast<T>(
    botId: string,
    updater: (bot: Bot, dmThread: ThreadSummary | undefined, snap: Readonly<AppBootstrapSnapshot>) => T,
    opts?: { reason?: string },
  ): T;
}

export interface ThinkingHeartbeatOptions {
  store: ThinkingHeartbeatStorePort;
  botId: string;
  startedAt?: number;
  intervalMs?: number;
  now?: () => number;
  hasActiveToolCall?: () => boolean;
  isAborted?: () => boolean;
  onTick?: (activity: string, elapsedSec: number) => void;
}

export interface ThinkingHeartbeatHandle {
  stop(): void;
  readonly isStopped: boolean;
}

/**
 * Zero-clone thinking liveness heartbeat:
 * While a bot run stays in `turnPhase === "thinking"` with no active tool call for >= 10s,
 * updates `bot.currentActivity` every 10s (e.g. `"正在深度思考… (20s)"`) via `store.patchBotEntityFast`
 * without cloning the full snapshot. Stops immediately on first tool call, delta, or turn end.
 */
export function startThinkingHeartbeat(opts: ThinkingHeartbeatOptions): ThinkingHeartbeatHandle {
  const intervalMs =
    typeof opts.intervalMs === "number" && opts.intervalMs > 0
      ? opts.intervalMs
      : DEFAULT_THINKING_HEARTBEAT_INTERVAL_MS;
  const nowFn = opts.now ?? Date.now;
  const baseStartedAt = typeof opts.startedAt === "number" && opts.startedAt > 0 ? opts.startedAt : nowFn();
  let stopped = false;
  let tickCount = 0;
  let timer: ReturnType<typeof setInterval> | null = null;

  const stop = () => {
    if (stopped) return;
    stopped = true;
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
  };

  timer = setInterval(() => {
    if (stopped || opts.store.isClosed || opts.isAborted?.()) {
      stop();
      return;
    }
    if (opts.hasActiveToolCall?.()) {
      stop();
      return;
    }

    let curBot: Bot | undefined;
    try {
      curBot = opts.store.getSnapshotReadOnly().bots.find((b) => b.id === opts.botId);
    } catch {
      stop();
      return;
    }

    if (!curBot || !curBot.busy) {
      stop();
      return;
    }

    if (curBot.turnPhase !== "thinking") {
      return;
    }

    tickCount += 1;
    const minStepSec = Math.max(1, Math.round((tickCount * intervalMs) / 1000));
    const wallElapsedSec = Math.round(Math.max(0, nowFn() - baseStartedAt) / 1000);
    const displaySec = Math.max(minStepSec, wallElapsedSec);
    const activity = `正在深度思考… (${displaySec}s)`;

    try {
      opts.store.patchBotEntityFast(
        opts.botId,
        (b) => {
          if (b.busy && b.turnPhase === "thinking") {
            b.currentActivity = activity;
          }
        },
        { reason: "thinking_heartbeat" },
      );
      opts.onTick?.(activity, displaySec);
    } catch {
      stop();
    }
  }, intervalMs);
  timer.unref?.();

  return {
    stop,
    get isStopped() {
      return stopped;
    },
  };
}

export function computeEffectiveInputTokens(usage?: Partial<LlmTokenUsage> | null): number {
  if (!usage) return 0;
  const input = typeof usage.inputTokens === "number" && Number.isFinite(usage.inputTokens) ? usage.inputTokens : 0;
  const cacheRead =
    typeof usage.cacheReadTokens === "number" && Number.isFinite(usage.cacheReadTokens) ? usage.cacheReadTokens : 0;
  const cacheCreate =
    typeof usage.cacheCreationTokens === "number" && Number.isFinite(usage.cacheCreationTokens)
      ? usage.cacheCreationTokens
      : 0;
  return cacheRead + cacheCreate > input ? input + cacheRead + cacheCreate : input;
}

/**
 * Inspects recent messages in a thread (preferring the target bot's latest turn usage)
 * to estimate the stored session's input context token footprint before `--resume`.
 */
export function resolveRecentThreadInputTokens(
  messages: ReadonlyArray<Message> | undefined,
  botId?: string,
): number {
  if (!Array.isArray(messages) || messages.length === 0) return 0;
  let fallbackTokens = 0;
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const m = messages[i] as (Message & { usage?: Partial<LlmTokenUsage> }) | undefined;
    if (!m || m.role !== "bot" || !m.usage) continue;
    const tokens = computeEffectiveInputTokens(m.usage);
    if (tokens <= 0) continue;
    if (!botId || m.senderBotId === botId) {
      return tokens;
    }
    if (fallbackTokens === 0) {
      fallbackTokens = tokens;
    }
  }
  return fallbackTokens;
}

export interface ShouldSkipCliResumeInput {
  readOnly?: boolean;
  sessionRole?: "worker" | "front";
  engine?: string | null;
  previousInputTokens?: number | null;
  tokenCeiling?: number;
}

/**
 * Smart Read-Only `--resume` Bloat Guard:
 * Prevents `antigravity` / `antigravity-acp` read-only (`--mode plan`) or `front` turns from
 * stalling for 3+ minutes reloading a >220K-token worker history when starting a read-only turn.
 * Fresh turns already receive `[Recent Conversation]` context in the prompt.
 */
export function shouldSkipCliResumeForTurn(input: ShouldSkipCliResumeInput): boolean {
  const isReadOnlyOrFront = Boolean(input.readOnly || input.sessionRole === "front");
  if (!isReadOnlyOrFront) return false;

  const eng = String(input.engine ?? "").trim().toLowerCase();
  const isAntigravity = eng === "antigravity" || eng === "antigravity-acp" || eng === "agy";
  if (!isAntigravity) return false;

  const ceiling =
    typeof input.tokenCeiling === "number" && Number.isFinite(input.tokenCeiling) && input.tokenCeiling > 0
      ? input.tokenCeiling
      : READ_ONLY_RESUME_TOKEN_CEILING;
  const prevTokens =
    typeof input.previousInputTokens === "number" && Number.isFinite(input.previousInputTokens)
      ? input.previousInputTokens
      : 0;

  return prevTokens > ceiling;
}

/**
 * Returns true when a `liveTaskCard.phase` represents an active human decision / approval card
 * (`"proposed"` or `"awaiting_approval"`) that MUST NEVER be overwritten to `"completed"` when
 * the proposing AI turn finishes.
 */
export function isPreservedInteractiveCardPhase(phase: string | null | undefined): boolean {
  return phase === "proposed" || phase === "awaiting_approval";
}

/**
 * Safe message `liveTaskCard` finalizer at turn exit:
 * - Preserves `"proposed"` and `"awaiting_approval"` cards (and their `proposedWorkflow`,
 *   `reviewGate`, `approvalGate`, and pending `steps`) completely untouched when a turn completes!
 * - Finalizes `"running"` / `"dispatching"` cards cleanly to `"completed"` or `"cancelled"`.
 */
export function finalizeLiveTaskCardOnTurnEnd(
  msg: Message,
  phase: "completed" | "cancelled",
  now: number,
): void {
  if (!msg.liveTaskCard) return;
  if (phase === "completed" && isPreservedInteractiveCardPhase(msg.liveTaskCard.phase)) {
    return;
  }
  const stepFinalStatus = phase === "cancelled" ? ("failed" as const) : ("done" as const);
  msg.liveTaskCard = {
    ...msg.liveTaskCard,
    phase,
    updatedAt: now,
    steps: (msg.liveTaskCard.steps ?? []).map((s) =>
      s.status === "running"
        ? { ...s, status: stepFinalStatus, completedAt: s.completedAt ?? now }
        : s,
    ),
  };
}
