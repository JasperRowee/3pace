import os from "node:os";
import { randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import {
  createKernel,
  isTerminalState,
  MAX_PAGE_LIMIT,
  pageMessages,
  toLiteSnapshot,
  type Kernel,
  type KernelDeps,
  type KernelEvent,
  type KernelEventOf,
  type ReconcileReport,
  type TurnPersistence,
  type TurnRun,
} from "@3pace/kernel";
import type { ThreePaceStore } from "./db.ts";

export const KERNEL_TURNS_KV_KEY = "kernel_turn_runs_v1";
export const KERNEL_SSE_EVENT = "kernel";

export type KernelBridgeDeps = Partial<
  Pick<
    KernelDeps,
    "executor" | "dispatch" | "upsertCard" | "onSettled" | "onError" | "now" | "newId" | "interruptHint" | "busOptions"
  >
> & {
  readonly log?: (msg: string, err?: unknown) => void;
  readonly flushDelayMs?: number;
  readonly maxPersistedTerminal?: number;
  readonly redactSnapshot?: <T extends Record<string, unknown>>(
    payload: T,
    req: IncomingMessage,
    url: URL,
  ) => T;
};

export interface KernelBridge {
  readonly kernel: Kernel;
  readonly ready: Promise<ReconcileReport | null>;
  handleKernelRoute(req: IncomingMessage, res: ServerResponse, url: URL): boolean;
  attachSse(req: IncomingMessage, res: ServerResponse, onBroken?: () => void): () => void;
  cursor(): string;
  dispose(): void;
}

const CURSOR_RE = /^([0-9A-Za-z_.-]{1,64}):(\d{1,15})$/;
const THREAD_MESSAGES_RE = /^\/api\/threads\/([^/]+)\/messages$/;
const INBOX_ITEM_RE = /^\/api\/inbox\/([^/]+)$/;

function writeJson(res: ServerResponse, status: number, payload: unknown): void {
  if (res.writableEnded) return;
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  res.end(body);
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

  const ready = kernel.turnStore.reconcileOnStartup(probe).then(
    (report) => {
      if (!disposed && report.orphanPids.length > 0) {
        kernel.runner.reapOrphans(report.orphanPids);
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
        const lite = deps.redactSnapshot ? deps.redactSnapshot(rawLite, req, url) : rawLite;
        writeJson(res, 200, {
          ...lite,
          kernel: {
            cursor: cursor(),
            live: kernel.liveTurns.snapshot(),
            activeTurns: kernel.turnStore.listActive(),
          },
        });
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
          writeJson(res, 400, { ok: false, error: "bad_id" });
          return true;
        }
        const snap = store.getSnapshotReadOnly();
        const exists =
          snap.threads.some((t) => t.id === threadId) ||
          Object.prototype.hasOwnProperty.call(snap.messagesByThread, threadId);
        if (!exists) {
          writeJson(res, 404, { ok: false, error: `Thread not found: ${threadId}` });
          return true;
        }
        const page = pageMessages(snap.messagesByThread[threadId] ?? [], {
          limit: rawLimit,
          before: searchParams.get("before"),
        });
        writeJson(res, 200, {
          ok: true,
          threadId,
          count: page.items.length,
          messages: page.items,
          hasMore: page.hasMore,
          nextBefore: page.nextBefore,
          limit: page.limit,
        });
        return true;
      }

      const inboxMatch = INBOX_ITEM_RE.exec(pathname);
      if (inboxMatch) {
        let itemId: string;
        try {
          itemId = decodeURIComponent(inboxMatch[1]!);
        } catch {
          writeJson(res, 400, { ok: false, error: "bad_id" });
          return true;
        }
        const item = (store.getSnapshotReadOnly().inbox ?? []).find((x) => x.id === itemId);
        if (!item) {
          writeJson(res, 404, { ok: false, error: "inbox_not_found" });
          return true;
        }
        writeJson(res, 200, { ok: true, item: { ...item } });
        return true;
      }

      return false;
    } catch (err) {
      log("route failed", err);
      writeJson(res, 500, { ok: false, error: "kernel_route_failed" });
      return true;
    }
  };

  const dispose = (): void => {
    if (disposed) return;
    disposed = true;
    for (const d of [...sseDetachers]) d();
    sseDetachers.clear();
    persistence.close();
  };

  return { kernel, ready, handleKernelRoute, attachSse, cursor, dispose };
}
