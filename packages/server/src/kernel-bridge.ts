import os from "node:os";
import { randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import {
  createKernel,
  DEFAULT_TURN_POLICY,
  isTerminalState,
  LearningLoop,
  LOCAL_USER_ID,
  MAX_PAGE_LIMIT,
  pageMessages,
  SessionRecallIndex,
  toErrorHint,
  toLiteSnapshot,
  type ErrorHint,
  type FtsSearchAdapter,
  type Kernel,
  type KernelDeps,
  type KernelEvent,
  type KernelEventOf,
  type LearningLoopOptions,
  type LearningLoopSnapshot,
  type RecallDocument,
  type RecallHit,
  type ReconcileReport,
  type RoomClaimResult,
  type TerminalTurnState,
  type TurnEpoch,
  type TurnKind,
  type TurnPersistence,
  type TurnPolicy,
  type TurnRun,
  type TurnTransitionPatch,
} from "@3pace/kernel";
import type { Message } from "@3pace/shared";
import type { ThreePaceStore } from "./db.ts";
import { createKernelRecallFtsAdapter, type KernelRecallFtsAdapter } from "./kernel-recall-fts.ts";
import { appendVaryHeader, gzipAsync, resAcceptsGzipMap } from "./routes/http.ts";

export const KERNEL_TURNS_KV_KEY = "kernel_turn_runs_v1";
export const KERNEL_LEARNING_KV_KEY = "kernel_learning_v1";
export const KERNEL_SSE_EVENT = "kernel";
const LEARNING_PERSIST_DEBOUNCE_MS = 2000;

export type KernelBridgeDeps = Partial<
  Pick<
    KernelDeps,
    "executor" | "dispatch" | "upsertCard" | "onSettled" | "onError" | "now" | "newId" | "interruptHint" | "busOptions"
  >
> & {
  readonly log?: (msg: string, err?: unknown) => void;
  readonly flushDelayMs?: number;
  readonly maxPersistedTerminal?: number;
  readonly slimLite?: <T extends Record<string, unknown>>(
    payload: T,
    req: IncomingMessage,
    url: URL,
  ) => T;
  readonly redactSnapshot?: <T extends Record<string, unknown>>(
    payload: T,
    req: IncomingMessage,
    url: URL,
  ) => T;
  readonly learningLoop?: LearningLoop | LearningLoopOptions;
  readonly learningPersistDebounceMs?: number;
  readonly recallAdapter?: FtsSearchAdapter;
};

export interface BridgeTurnStartInput {
  readonly turnId: string;
  readonly threadId: string;
  readonly botId: string;
  readonly rootTurnId?: string;
  readonly parentTurnId?: string | null;
  readonly kind?: TurnKind;
  readonly policy?: TurnPolicy;
  readonly initiatorId?: string;
  readonly initiatorBotId?: string | null;
  readonly triggerMessageId?: string | null;
  readonly sessionId?: string | null;
  readonly pid?: number | null;
}

export interface BridgeTurnEndOptions {
  readonly state?: TerminalTurnState | "waiting_approval";
  readonly error?: ErrorHint | unknown;
  readonly sessionId?: string | null;
  readonly replyMessageId?: string | null;
  readonly epoch?: TurnEpoch;
}

export interface KernelBridge {
  readonly kernel: Kernel;
  readonly learningLoop: LearningLoop;
  readonly sessionRecall: SessionRecallIndex;
  readonly ready: Promise<ReconcileReport | null>;
  handleKernelRoute(req: IncomingMessage, res: ServerResponse, url: URL): boolean;
  attachSse(req: IncomingMessage, res: ServerResponse, onBroken?: () => void): () => void;
  cursor(): string;
  claimRoomLock(botId: string, roomId: string, turnId: string): RoomClaimResult;
  releaseRoomLock(botId: string, turnId: string): boolean;
  markTurnStarted(input: BridgeTurnStartInput): TurnEpoch | null;
  markTurnEnded(turnId: string, opts?: BridgeTurnEndOptions): TurnRun | null;
  isBotLiveInThread(botId: string, threadId: string): boolean;
  persistLearning(): void;
  flushLearning(): void;
  indexMessageForRecall(threadId: string, msg: Message): void;
  syncRecallFromSnapshot(): void;
  dispose(): void;
}

const activeKernelBridges = new WeakMap<ThreePaceStore, KernelBridge>();

export function registerActiveKernelBridge(store: ThreePaceStore, bridge: KernelBridge | null): void {
  if (bridge === null) {
    activeKernelBridges.delete(store);
    return;
  }
  activeKernelBridges.set(store, bridge);
}

export function getActiveKernelBridge(store: ThreePaceStore): KernelBridge | null {
  return activeKernelBridges.get(store) ?? null;
}

const CURSOR_RE = /^([0-9A-Za-z_.-]{1,64}):(\d{1,15})$/;
const KERNEL_RECALL_PATH = "/api/kernel/recall";
const MAX_RECALL_MESSAGES_PER_THREAD = 50;
const THREAD_MESSAGES_RE = /^\/api\/threads\/([^/]+)\/messages$/;
const INBOX_ITEM_RE = /^\/api\/inbox\/([^/]+)$/;

const KERNEL_GZIP_MIN_BYTES = 1024;

function writeJson(res: ServerResponse, status: number, payload: unknown, req?: IncomingMessage): void {
  if (res.writableEnded || res.destroyed) return;
  const body = JSON.stringify(payload);
  const buf = Buffer.from(body, "utf8");
  const acceptEncoding = req?.headers["accept-encoding"];
  const acceptsGzip =
    (typeof acceptEncoding === "string" && /\bgzip\b/i.test(acceptEncoding)) ||
    resAcceptsGzipMap.get(res) === true;

  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");

  if (acceptsGzip && buf.byteLength > KERNEL_GZIP_MIN_BYTES) {
    void gzipAsync(buf, { level: 6 }).then(
      (compressed) => {
        if (res.writableEnded || res.destroyed) return;
        res.setHeader("Content-Encoding", "gzip");
        appendVaryHeader(res, "Accept-Encoding");
        res.setHeader("Content-Length", String(compressed.byteLength));
        res.end(compressed);
      },
      () => {
        if (res.writableEnded || res.destroyed) return;
        res.setHeader("Content-Length", String(buf.byteLength));
        res.end(buf);
      },
    );
    return;
  }

  res.setHeader("Content-Length", String(buf.byteLength));
  res.end(buf);
}

function createKvTurnPersistence(
  store: ThreePaceStore,
  opts: { flushDelayMs: number; maxPersistedTerminal: number; log: (m: string, e?: unknown) => void },
): TurnPersistence & { pidStartedAt: Map<number, number>; close(): void } {
  const records = new Map<string, TurnRun>();
  const pidStartedAt = new Map<number, number>();
  let timer: ReturnType<typeof setTimeout> | null = null;
  let closed = false;

  const flush = (): void => {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    const active: TurnRun[] = [];
    const terminal: TurnRun[] = [];
    for (const r of records.values()) {
      if (isTerminalState(r.state)) terminal.push(r);
      else active.push(r);
    }
    terminal.sort((a, b) => (b.endedAt ?? b.queuedAt) - (a.endedAt ?? a.queuedAt));
    const kept = [...active, ...terminal.slice(0, opts.maxPersistedTerminal)];
    if (terminal.length > opts.maxPersistedTerminal) {
      for (const dropped of terminal.slice(opts.maxPersistedTerminal)) {
        records.delete(dropped.id);
      }
    }
    try {
      store.setKv(KERNEL_TURNS_KV_KEY, kept);
    } catch (err) {
      opts.log("flush failed", err);
    }
  };

  const schedule = (): void => {
    if (closed || timer) return;
    timer = setTimeout(flush, opts.flushDelayMs);
    timer.unref?.();
  };

  return {
    pidStartedAt,
    async load(): Promise<readonly TurnRun[]> {
      const raw = store.getKv<unknown>(KERNEL_TURNS_KV_KEY);
      if (!Array.isArray(raw)) return [];
      const valid: TurnRun[] = [];
      for (const item of raw) {
        if (!item || typeof item !== "object") continue;
        const rec = item as Partial<TurnRun>;
        if (typeof rec.id !== "string" || typeof rec.state !== "string") continue;
        const turn = item as TurnRun;
        records.set(turn.id, turn);
        if (typeof turn.pid === "number" && typeof turn.startedAt === "number") {
          pidStartedAt.set(turn.pid, turn.startedAt);
        }
        valid.push(turn);
      }
      return valid;
    },
    save(turn: TurnRun): void {
      records.set(turn.id, turn);
      schedule();
    },
    saveMany(turns: readonly TurnRun[]): void {
      for (const t of turns) records.set(t.id, t);
      schedule();
    },
    close(): void {
      if (closed) return;
      flush();
      closed = true;
    },
  };
}

function parseCursor(raw: string | null | undefined, instanceId: string): number | "restart" | null {
  const trimmed = (raw ?? "").trim();
  if (!trimmed) return null;
  const m = CURSOR_RE.exec(trimmed);
  if (!m) return "restart";
  if (m[1] !== instanceId) return "restart";
  const seq = Number(m[2]);
  return Number.isSafeInteger(seq) && seq >= 0 ? seq : "restart";
}

export function createKernelBridge(store: ThreePaceStore, deps: KernelBridgeDeps = {}): KernelBridge {
  const log = deps.log ?? ((msg, err) => console.warn(`[kernel-bridge] ${msg}`, err ?? ""));
  const now = deps.now ?? Date.now;
  const newId = deps.newId ?? randomUUID;
  const persistence = createKvTurnPersistence(store, {
    flushDelayMs: deps.flushDelayMs ?? 200,
    maxPersistedTerminal: deps.maxPersistedTerminal ?? 500,
    log,
  });

  const noopExecutor: KernelDeps["executor"] = {
    async run() {
      return { outcome: "completed", sessionId: null, replyMessageId: null };
    },
    kill() {
      // no-op default executor until runner bridge attaches
    },
  };

  const kernel = createKernel({
    persistence,
    executor: deps.executor ?? noopExecutor,
    dispatch: deps.dispatch ?? (() => ({ ok: false as const, reason: "dispatch_unwired" })),
    upsertCard: deps.upsertCard ?? (() => {}),
    onSettled: deps.onSettled,
    onError: deps.onError,
    interruptHint: deps.interruptHint,
    busOptions: deps.busOptions,
    now,
    newId,
    onPersistError: (err, turn) => log(`persist failed ${turn?.id ?? "-"}`, err),
  });

  let hydratedLearning: Partial<LearningLoopSnapshot> | null = null;
  if (!(deps.learningLoop instanceof LearningLoop)) {
    try {
      const raw = store.getKv<unknown>(KERNEL_LEARNING_KV_KEY);
      if (raw && typeof raw === "object") {
        hydratedLearning = raw as Partial<LearningLoopSnapshot>;
      }
    } catch (err) {
      log("rehydrate learning loop failed", err);
    }
  }
  const learningLoop =
    deps.learningLoop instanceof LearningLoop
      ? deps.learningLoop
      : new LearningLoop({
          now,
          ...(hydratedLearning?.mode ? { mode: hydratedLearning.mode } : {}),
          ...(Array.isArray(hydratedLearning?.entries) ? { entries: hydratedLearning.entries } : {}),
          ...(Array.isArray(hydratedLearning?.pending) ? { pending: hydratedLearning.pending } : {}),
          ...(hydratedLearning?.recurrences ? { recurrences: hydratedLearning.recurrences } : {}),
          ...deps.learningLoop,
        });

  const learningDebounceMs =
    typeof deps.learningPersistDebounceMs === "number" && Number.isFinite(deps.learningPersistDebounceMs) && deps.learningPersistDebounceMs >= 0
      ? deps.learningPersistDebounceMs
      : LEARNING_PERSIST_DEBOUNCE_MS;
  let learningPersistTimer: ReturnType<typeof setTimeout> | null = null;
  let learningPersistDirty = false;
  let lastLearningPersistedAt = 0;

  const flushLearning = (): void => {
    if (learningPersistTimer) {
      clearTimeout(learningPersistTimer);
      learningPersistTimer = null;
    }
    if (!learningPersistDirty) return;
    learningPersistDirty = false;
    try {
      store.setKv(KERNEL_LEARNING_KV_KEY, learningLoop.toJSON());
      lastLearningPersistedAt = now();
    } catch (err) {
      log("persist learning loop failed", err);
    }
  };

  const persistLearning = (): void => {
    if (disposed) return;
    learningPersistDirty = true;
    if (learningPersistTimer) return;
    const elapsed = lastLearningPersistedAt > 0 ? Math.max(0, now() - lastLearningPersistedAt) : learningDebounceMs;
    const delay = learningDebounceMs === 0 ? 0 : Math.max(learningDebounceMs - elapsed, 50);
    learningPersistTimer = setTimeout(() => {
      learningPersistTimer = null;
      flushLearning();
    }, delay);
    learningPersistTimer.unref?.();
  };

  let ownedRecallFts: KernelRecallFtsAdapter | null = null;
  const effectiveRecallAdapter: FtsSearchAdapter | undefined =
    deps.recallAdapter ??
    (typeof store.dataDir === "string" && store.dataDir.trim().length > 0
      ? (ownedRecallFts = createKernelRecallFtsAdapter({ dataDir: store.dataDir, log }))
      : undefined);

  const sessionRecall = new SessionRecallIndex({ adapter: effectiveRecallAdapter });
  const syncedRecallIds = new Set<string>();

  const indexMessageForRecall = (threadId: string, msg: Message): void => {
    if (disposed || !threadId || !msg?.id) return;
    const text = (msg.text ?? "").trim();
    if (!text) return;
    const snap = store.getSnapshotReadOnly();
    const thread = (snap.threads ?? []).find((t) => t.id === threadId);
    const scope: RecallDocument["scope"] = thread?.kind === "group" ? "group" : "private";
    const projectId = thread?.projectId ?? "";
    const id = `msg:${threadId}:${msg.id}`;
    syncedRecallIds.add(id);
    sessionRecall.upsert({
      id,
      threadId,
      projectId,
      scope,
      title: thread?.title || msg.senderName || threadId,
      content: text,
      updatedAt: msg.editedAt ?? msg.createdAt ?? now(),
    });
  };

  const syncSessionRecallFromSnapshot = (): void => {
    const snap = store.getSnapshotReadOnly();
    const nextIds = new Set<string>();

    for (const project of snap.projects ?? []) {
      for (const doc of project.normDocs ?? []) {
        const content = doc.content?.trim() ?? "";
        const title = doc.title?.trim() || doc.slot?.trim() || project.name;
        if (!content && !title) continue;
        const id = `norm:${project.id}:${doc.id}`;
        nextIds.add(id);
        sessionRecall.upsert({
          id,
          threadId: "",
          projectId: project.id,
          scope: "project",
          title,
          content: doc.content ?? "",
          updatedAt: doc.updatedAt || project.updatedAt || 0,
        });
      }
    }

    const threadById = new Map((snap.threads ?? []).map((t) => [t.id, t]));
    for (const [threadId, msgs] of Object.entries(snap.messagesByThread ?? {})) {
      if (!Array.isArray(msgs) || msgs.length === 0) continue;
      const thread = threadById.get(threadId);
      const scope = thread?.kind === "group" ? "group" : "private";
      const projectId = thread?.projectId ?? "";
      const recent = msgs.slice(-MAX_RECALL_MESSAGES_PER_THREAD);
      for (const msg of recent) {
        if (!msg.text?.trim()) continue;
        const id = `msg:${threadId}:${msg.id}`;
        nextIds.add(id);
        sessionRecall.upsert({
          id,
          threadId,
          projectId,
          scope,
          title: thread?.title || msg.senderName || threadId,
          content: msg.text,
          updatedAt: msg.editedAt ?? msg.createdAt ?? 0,
        });
      }
    }

    for (const prevId of syncedRecallIds) {
      if (!nextIds.has(prevId)) sessionRecall.remove(prevId);
    }
    syncedRecallIds.clear();
    for (const id of nextIds) syncedRecallIds.add(id);
  };

  // Hydrate SessionRecall from persisted snapshot once at startup so historical
  // threads/messages and project docs are immediately eligible for prompt recall.
  try {
    syncSessionRecallFromSnapshot();
  } catch (err) {
    log("startup session recall hydration failed", err);
  }

  // Same-boot PID reuse after crash is accepted as low-probability residual risk.
  const bootAt = Date.now() - os.uptime() * 1000;
  const probe = (pid: number): boolean => {
    if (!Number.isSafeInteger(pid) || pid <= 1) return false;
    const started = persistence.pidStartedAt.get(pid);
    if (started === undefined || started < bootAt) return false;
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };

  let disposed = false;
  const sseDetachers = new Set<() => void>();
  const pendingBeforeReady = new Map<string, BridgeTurnStartInput>();

  const startTurnInStore = (input: BridgeTurnStartInput): TurnEpoch | null => {
    const turnId = input.turnId.trim();
    const threadId = input.threadId.trim();
    const botId = input.botId.trim();
    if (!turnId || !threadId || !botId) return null;

    try {
      const existing = kernel.turnStore.get(turnId);
      if (!existing) {
        const explicitRoot = input.rootTurnId?.trim() || undefined;
        const explicitParent = input.parentTurnId?.trim() || null;
        const parentTurnId = explicitParent ?? (explicitRoot && explicitRoot !== turnId ? explicitRoot : null);
        const rootTurnId = parentTurnId ? (explicitRoot ?? kernel.turnStore.get(parentTurnId)?.rootTurnId ?? parentTurnId) : undefined;
        kernel.turnStore.create({
          id: turnId,
          threadId,
          botId,
          kind: input.kind ?? "chat",
          policy: input.policy ?? DEFAULT_TURN_POLICY,
          initiatorId: input.initiatorId?.trim() || LOCAL_USER_ID,
          parentTurnId,
          rootTurnId,
          initiatorBotId: input.initiatorBotId?.trim() || null,
          triggerMessageId: input.triggerMessageId ?? null,
          sessionId: input.sessionId ?? null,
        });
        kernel.turnStore.transition(turnId, "running");
      } else if (existing.state === "queued" || existing.state === "waiting_approval") {
        kernel.turnStore.transition(turnId, "running");
      } else if (existing.state === "running") {
        if (input.sessionId !== undefined && input.sessionId !== existing.sessionId) {
          kernel.turnStore.annotate(turnId, { sessionId: input.sessionId });
        }
      } else {
        return null;
      }

      if (typeof input.pid === "number" && Number.isSafeInteger(input.pid) && input.pid > 0) {
        kernel.turnStore.attachPid(turnId, input.pid);
      }
      return kernel.liveTurns.get(turnId)?.epoch ?? null;
    } catch (err) {
      log(`markTurnStarted failed ${turnId}`, err);
      return null;
    }
  };

  const ready = kernel.turnStore.reconcileOnStartup(probe).then(
    (report) => {
      if (!disposed) {
        if (report.orphanPids.length > 0) {
          kernel.runner.reapOrphans(report.orphanPids);
        }
        if (pendingBeforeReady.size > 0) {
          const queued = [...pendingBeforeReady.values()];
          pendingBeforeReady.clear();
          for (const item of queued) {
            startTurnInStore(item);
          }
        }
      }
      return report;
    },
    (err) => {
      log("reconcileOnStartup failed", err);
      return null;
    },
  );

  const cursor = (): string => `${kernel.bus.instanceId}:${kernel.bus.lastSeq}`;

  const formatFrame = (evt: KernelEvent, frameId?: string): string =>
    `id: ${frameId ?? `${kernel.bus.instanceId}:${evt.seq}`}\nevent: ${KERNEL_SSE_EVENT}\ndata: ${JSON.stringify(evt)}\n\n`;

  const attachSse = (req: IncomingMessage, res: ServerResponse, onBroken?: () => void): (() => void) => {
    if (disposed) return () => {};
    let detached = false;
    let unsub: (() => void) | null = null;
    const detach = () => {
      if (detached) return;
      detached = true;
      sseDetachers.delete(detach);
      unsub?.();
      unsub = null;
    };
    const writeSafe = (frame: string): boolean => {
      if (detached || res.writableEnded || res.destroyed) {
        detach();
        return false;
      }
      try {
        res.write(frame);
        return true;
      } catch {
        detach();
        onBroken?.();
        return false;
      }
    };

    const reqUrl = new URL(req.url ?? "/api/events", "http://127.0.0.1");
    const rawCursor =
      (typeof req.headers["last-event-id"] === "string" ? req.headers["last-event-id"] : null) ??
      reqUrl.searchParams.get("kernelSince");
    const parsed = parseCursor(rawCursor, kernel.bus.instanceId);

    let lastSent = -1;
    const sendResync = (reason: "gap" | "restart" | "overflow") => {
      const evt: KernelEventOf<"resync"> = { type: "resync", reason, seq: kernel.bus.lastSeq, at: now() };
      writeSafe(formatFrame(evt, cursor()));
      lastSent = kernel.bus.lastSeq;
    };

    if (parsed === "restart") {
      sendResync("restart");
    } else if (typeof parsed === "number") {
      const replay = kernel.bus.replaySince(parsed);
      if (replay.ok) {
        for (const evt of replay.events) {
          if (!writeSafe(formatFrame(evt))) return detach;
          lastSent = evt.seq;
        }
      } else {
        sendResync(replay.reason);
      }
    }

    unsub = kernel.bus.subscribe((evt) => {
      if (evt.seq <= lastSent) return;
      if (writeSafe(formatFrame(evt))) {
        lastSent = evt.seq;
      }
    });
    sseDetachers.add(detach);
    return detach;
  };

  const handleKernelRoute = (req: IncomingMessage, res: ServerResponse, url: URL): boolean => {
    if (disposed || req.method !== "GET") return false;
    const { pathname, searchParams } = url;
    try {
      if (pathname === "/api/snapshot/lite") {
        const snap = store.getSnapshotReadOnly();
        const rawLite = toLiteSnapshot(snap) as unknown as Record<string, unknown>;
        const slimmed = deps.slimLite ? deps.slimLite(rawLite, req, url) : rawLite;
        const lite = deps.redactSnapshot ? deps.redactSnapshot(slimmed, req, url) : slimmed;
        writeJson(
          res,
          200,
          {
            ...lite,
            kernel: {
              cursor: cursor(),
              live: kernel.liveTurns.snapshot(),
              activeTurns: kernel.turnStore.listActive(),
            },
          },
          req,
        );
        return true;
      }

      if (pathname === KERNEL_RECALL_PATH) {
        const q = (searchParams.get("q") ?? "").trim();
        if (!q || q.length > 512) {
          writeJson(res, 400, { ok: false, error: "bad_query" }, req);
          return true;
        }
        const projectId = searchParams.get("projectId")?.trim() || undefined;
        const threadId = searchParams.get("threadId")?.trim() || undefined;
        const rawLimit = Number(searchParams.get("limit"));
        syncSessionRecallFromSnapshot();
        sessionRecall
          .search({
            query: q,
            projectId,
            threadId,
            allowPrivate: false,
            limit: Number.isFinite(rawLimit) && rawLimit > 0 ? rawLimit : undefined,
          })
          .then(
            (hits: RecallHit[]) => writeJson(res, 200, { ok: true, hits }, req),
            (err) => {
              log("recall failed", err);
              writeJson(res, 500, { ok: false, error: "kernel_recall_failed" }, req);
            },
          );
        return true;
      }

      const threadMatch = THREAD_MESSAGES_RE.exec(pathname);
      if (threadMatch) {
        const hasBefore = searchParams.has("before");
        const rawLimit = searchParams.get("limit");
        const parsedLimit = rawLimit !== null ? Number(rawLimit) : NaN;
        const claimsRoute = hasBefore || (Number.isFinite(parsedLimit) && parsedLimit > 0 && parsedLimit <= MAX_PAGE_LIMIT);
        if (!claimsRoute) return false;

        let threadId: string;
        try {
          threadId = decodeURIComponent(threadMatch[1]!);
        } catch {
          writeJson(res, 400, { ok: false, error: "bad_id" }, req);
          return true;
        }
        const snap = store.getSnapshotReadOnly();
        const exists =
          snap.threads.some((t) => t.id === threadId) ||
          Object.prototype.hasOwnProperty.call(snap.messagesByThread, threadId);
        if (!exists) {
          writeJson(res, 404, { ok: false, error: `Thread not found: ${threadId}` }, req);
          return true;
        }
        const page = pageMessages(snap.messagesByThread[threadId] ?? [], {
          limit: rawLimit,
          before: searchParams.get("before"),
        });
        writeJson(
          res,
          200,
          {
            ok: true,
            threadId,
            count: page.items.length,
            messages: page.items,
            hasMore: page.hasMore,
            nextBefore: page.nextBefore,
            limit: page.limit,
          },
          req,
        );
        return true;
      }

      const inboxMatch = INBOX_ITEM_RE.exec(pathname);
      if (inboxMatch) {
        let itemId: string;
        try {
          itemId = decodeURIComponent(inboxMatch[1]!);
        } catch {
          writeJson(res, 400, { ok: false, error: "bad_id" }, req);
          return true;
        }
        const item = (store.getSnapshotReadOnly().inbox ?? []).find((x) => x.id === itemId);
        if (!item) {
          writeJson(res, 404, { ok: false, error: "inbox_not_found" }, req);
          return true;
        }
        writeJson(res, 200, { ok: true, item: { ...item } }, req);
        return true;
      }

      return false;
    } catch (err) {
      log("route failed", err);
      writeJson(res, 500, { ok: false, error: "kernel_route_failed" });
      return true;
    }
  };

  const claimRoomLock = (botId: string, roomId: string, turnId: string): RoomClaimResult =>
    kernel.roomLock.tryClaim(botId, roomId, turnId);

  const releaseRoomLock = (botId: string, turnId: string): boolean =>
    kernel.roomLock.release(botId, turnId);

  const markTurnStarted = (input: BridgeTurnStartInput): TurnEpoch | null => {
    if (disposed) return null;
    const turnId = input.turnId.trim();
    const threadId = input.threadId.trim();
    const botId = input.botId.trim();
    if (!turnId || !threadId || !botId) return null;

    if (!kernel.turnStore.ready) {
      pendingBeforeReady.set(turnId, { ...input, turnId, threadId, botId });
      return null;
    }
    return startTurnInStore({ ...input, turnId, threadId, botId });
  };

  const markTurnEnded = (turnId: string, opts?: BridgeTurnEndOptions): TurnRun | null => {
    const id = turnId.trim();
    if (!id) return null;

    if (pendingBeforeReady.delete(id)) {
      kernel.roomLock.releaseTurn(id);
      return null;
    }

    const targetState = opts?.state ?? "completed";
    const patch: TurnTransitionPatch = {
      ...(opts?.sessionId !== undefined ? { sessionId: opts.sessionId } : {}),
      ...(opts?.replyMessageId !== undefined ? { replyMessageId: opts.replyMessageId } : {}),
      ...(targetState === "failed" || targetState === "interrupted"
        ? {
            error:
              opts?.error !== undefined
                ? toErrorHint(opts.error)
                : targetState === "interrupted"
                  ? toErrorHint({ code: "interrupted_by_restart", message: "任务已中断" })
                  : toErrorHint("unknown"),
          }
        : {}),
    };

    try {
      const existing = kernel.turnStore.ready ? kernel.turnStore.get(id) : null;
      if (!existing) {
        kernel.liveTurns.end(id, opts?.epoch);
        kernel.roomLock.releaseTurn(id);
        return null;
      }
      if (isTerminalState(existing.state)) {
        kernel.liveTurns.end(id, opts?.epoch);
        kernel.roomLock.releaseTurn(id);
        return existing;
      }
      if (existing.state === "running") {
        if (opts?.epoch !== undefined && !kernel.liveTurns.accept(id, opts.epoch)) {
          return existing;
        }
        const updated = kernel.turnStore.transition(id, targetState, patch, "running");
        kernel.roomLock.releaseTurn(id);
        return updated;
      }
      if (targetState === "cancelled") {
        const updated = kernel.turnStore.transition(id, "cancelled", patch);
        kernel.roomLock.releaseTurn(id);
        return updated;
      }
      if (targetState === "waiting_approval" && existing.state === "waiting_approval") {
        kernel.roomLock.releaseTurn(id);
        return existing;
      }
      // queued or waiting_approval ending as completed/failed/interrupted
      kernel.turnStore.transition(id, "running");
      const updated = kernel.turnStore.transition(id, targetState, patch, "running");
      kernel.roomLock.releaseTurn(id);
      return updated;
    } catch (err) {
      log(`markTurnEnded failed ${id}`, err);
      kernel.liveTurns.end(id, opts?.epoch);
      kernel.roomLock.releaseTurn(id);
      return kernel.turnStore.get(id);
    }
  };

  const isBotLiveInThread = (botId: string, threadId: string): boolean => {
    if (!botId || !threadId) return false;
    if (kernel.liveTurns.isBotBusy(botId) && kernel.liveTurns.isThreadHot(threadId)) {
      for (const entry of kernel.liveTurns.snapshot().turns) {
        if (entry.phase === "running" && entry.botId === botId && entry.threadId === threadId) {
          return true;
        }
      }
    }
    if (pendingBeforeReady.size > 0) {
      for (const pending of pendingBeforeReady.values()) {
        if (pending.botId === botId && pending.threadId === threadId) {
          return true;
        }
      }
    }
    return false;
  };

  let offStoreClose: (() => void) | null = null;

  const dispose = (): void => {
    if (disposed) return;
    disposed = true;
    offStoreClose?.();
    offStoreClose = null;
    if (activeKernelBridges.get(store) === bridge) {
      activeKernelBridges.delete(store);
    }
    for (const turnId of pendingBeforeReady.keys()) {
      kernel.roomLock.releaseTurn(turnId);
    }
    pendingBeforeReady.clear();
    for (const d of [...sseDetachers]) d();
    sseDetachers.clear();
    syncedRecallIds.clear();
    sessionRecall.clear({ preserveAdapter: true });
    ownedRecallFts?.close();
    ownedRecallFts = null;
    flushLearning();
    persistence.close();
  };

  const bridge: KernelBridge = {
    kernel,
    learningLoop,
    sessionRecall,
    ready,
    handleKernelRoute,
    attachSse,
    cursor,
    claimRoomLock,
    releaseRoomLock,
    markTurnStarted,
    markTurnEnded,
    isBotLiveInThread,
    persistLearning,
    flushLearning,
    indexMessageForRecall,
    syncRecallFromSnapshot: syncSessionRecallFromSnapshot,
    dispose,
  };

  registerActiveKernelBridge(store, bridge);
  if (typeof store.onClose === "function") {
    offStoreClose = store.onClose(() => dispose());
  }

  return bridge;
}
