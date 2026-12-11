/**
 * @3pace/kernel turn-store — single-writer in-memory authority and write-through store for TurnRun.
 * Invariants:
 * 1. Single writer: TurnRun objects are created and replaced only by this store. Every write freezes
 *    a new object with `revision + 1`; nothing is mutated in place.
 * 2. Guarded transitions: all state changes go through `LEGAL_TRANSITIONS`. Illegal, self, unknown-id
 *    or bad-patch writes throw `TurnStoreError` before any side effect. The only edge outside the
 *    table is `queued|running → interrupted`, reachable solely via `reconcileOnStartup`.
 * 3. Commit order: validate → LiveTurns side effect → memory → `persistence.save` → `bus.publish`.
 *    Re-entrant listeners always observe committed state.
 * 4. No ghost busy: `state === 'running'` ⇔ LiveTurns holds a `running` entry (`→running` calls
 *    `live.begin`, `→waiting_approval` parks the current epoch, `→terminal` calls `live.end(id)`).
 * 5. Memory is authoritative: persistence errors are reported and never roll back a write; adapters
 *    keep the highest `revision` per id.
 * 6. Lifecycle: every mutation throws `lifecycle` until `reconcileOnStartup` resolves (runs once).
 */

import { TERMINAL_TURN_STATES, TURN_STATES } from './contracts.ts';
import type { ErrorHint, NextTurnState, TerminalTurnState, TurnRun, TurnState } from './contracts.ts';
import type { KernelEventBus } from './event-bus.ts';
import type { LiveTurnEntry, LiveTurns } from './live-turns.ts';

const f = <const T extends readonly TurnState[]>(a: T): T => Object.freeze(a);

export const LEGAL_TRANSITIONS = Object.freeze({
  queued: f(['running', 'cancelled']),
  running: f(['waiting_approval', 'completed', 'failed', 'cancelled', 'interrupted']),
  waiting_approval: f(['running', 'cancelled']),
  completed: f([]), failed: f([]), cancelled: f([]), interrupted: f([]),
} satisfies { readonly [S in TurnState]: readonly NextTurnState<S>[] });

type Missing = { [S in TurnState]: Exclude<NextTurnState<S>, (typeof LEGAL_TRANSITIONS)[S][number]> }[TurnState];
const _exhaustive: [Missing] extends [never] ? true : never = true; void _exhaustive;

/** Restart-only edge; never reachable through transition(). */
export const RESTART_INTERRUPTIBLE = Object.freeze(['queued', 'running'] as const satisfies readonly TurnState[]);

const DEFAULT_MAX_TERMINAL = 5000;
const TERMINAL_SET: ReadonlySet<TurnState> = new Set<TurnState>(TERMINAL_TURN_STATES);
const VALID_STATE_SET: ReadonlySet<string> = new Set<string>(TURN_STATES);
const RESTART_SET: ReadonlySet<TurnState> = new Set<TurnState>(RESTART_INTERRUPTIBLE);

const INTERRUPT_HINT_RESUMABLE: ErrorHint = Object.freeze({
  code: 'interrupted_by_restart', message: '应用重启时任务中断，可继续',
  action: 'retry', retryable: true, detail: null,
});
const INTERRUPT_HINT_TERMINAL: ErrorHint = Object.freeze({
  code: 'interrupted_by_restart', message: '应用重启时任务中断',
  action: 'none', retryable: false, detail: null,
});
const defaultInterruptHint = (_turn: TurnRun, resumable: boolean): ErrorHint =>
  resumable ? INTERRUPT_HINT_RESUMABLE : INTERRUPT_HINT_TERMINAL;
const defaultOnPersistError = (error: unknown, turn: TurnRun | null): void => {
  console.error('[kernel/turn-store] persistence failed', turn?.id ?? null, error);
};
const isNonEmpty = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0;
const freezeHint = (h: ErrorHint): ErrorHint => (Object.isFrozen(h) ? h : Object.freeze({ ...h }));
const compareTurns = (a: TurnRun, b: TurnRun): number =>
  a.queuedAt !== b.queuedAt ? a.queuedAt - b.queuedAt : a.id < b.id ? -1 : a.id > b.id ? 1 : 0;

export function canTransition(from: TurnState, to: TurnState): boolean {
  return Object.hasOwn(LEGAL_TRANSITIONS, from) && (LEGAL_TRANSITIONS[from] as readonly TurnState[]).includes(to);
}
export function isTerminalState(s: TurnState): s is TerminalTurnState { return TERMINAL_SET.has(s); }

export type TurnStoreErrorCode = 'not_found' | 'duplicate' | 'illegal_transition' | 'invalid_input' | 'lifecycle';
export class TurnStoreError extends Error {
  readonly code: TurnStoreErrorCode; readonly turnId: string | null;
  readonly from: TurnState | null; readonly to: TurnState | null;
  constructor(code: TurnStoreErrorCode, turnId: string | null = null, from: TurnState | null = null, to: TurnState | null = null) {
    super(`turn-store: ${code} ${turnId ?? ''} ${from ?? ''}→${to ?? ''}`);
    this.name = 'TurnStoreError';
    this.code = code; this.turnId = turnId; this.from = from; this.to = to;
  }
}

export interface TurnPersistence {
  /** Called exactly once, by reconcileOnStartup. May return any subset (e.g. recent history). */
  load(): readonly TurnRun[] | Promise<readonly TurnRun[]>;
  /** Write-through after each commit; may debounce. MUST keep highest revision per id. */
  save(turn: TurnRun): void | Promise<void>;
  /** Optional batch used by reconcile; falls back to save() per turn. */
  saveMany?(turns: readonly TurnRun[]): void | Promise<void>;
}

export function createMemoryTurnPersistence(seed?: readonly TurnRun[]): TurnPersistence & { readonly records: ReadonlyMap<string, TurnRun> } {
  const records = new Map<string, TurnRun>();
  const put = (turn: TurnRun): void => {
    const prev = records.get(turn.id);
    if (!prev || turn.revision >= prev.revision) records.set(turn.id, Object.isFrozen(turn) ? turn : Object.freeze({ ...turn }));
  };
  if (seed) for (const turn of seed) put(turn);
  return Object.freeze({
    records,
    load: () => Object.freeze([...records.values()]),
    save: put,
    saveMany: (turns: readonly TurnRun[]) => { for (const turn of turns) put(turn); },
  });
}

export interface TurnCreateInput {
  readonly id?: string; readonly threadId: string; readonly botId: string;
  readonly kind: TurnRun['kind']; readonly policy: TurnRun['policy']; readonly initiatorId: string;
  readonly parentTurnId?: string | null; readonly rootTurnId?: string; readonly initiatorBotId?: string | null;
  readonly triggerMessageId?: string | null; readonly workflow?: TurnRun['workflow']; readonly workerTier?: TurnRun['workerTier'];
  readonly attempt?: number; readonly sessionId?: string | null;
}
export interface TurnTransitionPatch {
  readonly error?: ErrorHint | null; readonly sessionId?: string | null; readonly replyMessageId?: string | null;
}
export interface TurnAnnotation { readonly sessionId?: string | null; readonly replyMessageId?: string | null; }
export interface TurnListFilter { readonly threadId?: string; readonly botId?: string; readonly rootTurnId?: string; }
export type PidProbe = (pid: number) => boolean;

export interface ReconcileReport {
  readonly interrupted: readonly TurnRun[];
  readonly resumable: readonly TurnRun[];
  readonly orphanPids: readonly number[];
  readonly waitingApproval: readonly TurnRun[];
  readonly clearedLive: readonly LiveTurnEntry[];
  readonly skipped: number;
}

export interface TurnRunStoreOptions {
  readonly persistence: TurnPersistence; readonly bus: KernelEventBus; readonly liveTurns: LiveTurns;
  readonly now?: () => number; readonly newId?: () => string;
  readonly maxTerminalInMemory?: number;
  readonly interruptHint?: (turn: TurnRun, resumable: boolean) => ErrorHint;
  readonly onPersistError?: (error: unknown, turn: TurnRun | null) => void;
}

export class TurnRunStore {
  readonly #turns = new Map<string, TurnRun>();
  readonly #active = new Set<string>();
  readonly #byThread = new Map<string, Set<string>>();
  readonly #terminalOrder = new Set<string>();
  #phase: 'cold' | 'reconciling' | 'ready' = 'cold';
  readonly #persistence: TurnPersistence;
  readonly #bus: KernelEventBus;
  readonly #live: LiveTurns;
  readonly #now: () => number;
  readonly #newId: () => string;
  readonly #maxTerminal: number;
  readonly #interruptHint: (turn: TurnRun, resumable: boolean) => ErrorHint;
  readonly #onPersistError: (error: unknown, turn: TurnRun | null) => void;

  constructor(opts: TurnRunStoreOptions) {
    this.#persistence = opts.persistence; this.#bus = opts.bus; this.#live = opts.liveTurns;
    this.#now = opts.now ?? (() => Date.now());
    this.#newId = opts.newId ?? (() => globalThis.crypto.randomUUID());
    const rawMax = opts.maxTerminalInMemory ?? DEFAULT_MAX_TERMINAL;
    this.#maxTerminal = Number.isFinite(rawMax) ? Math.max(1, Math.trunc(rawMax))
      : rawMax === Number.POSITIVE_INFINITY ? Number.POSITIVE_INFINITY : DEFAULT_MAX_TERMINAL;
    this.#interruptHint = opts.interruptHint ?? defaultInterruptHint;
    this.#onPersistError = opts.onPersistError ?? defaultOnPersistError;
  }

  get ready(): boolean { return this.#phase === 'ready'; }
  get(turnId: string): TurnRun | null { return this.#turns.get(turnId) ?? null; }

  create(input: TurnCreateInput): TurnRun {
    if (this.#phase !== 'ready') throw new TurnStoreError('lifecycle', input?.id ?? null);
    const id = input.id ?? this.#newId();
    if (!isNonEmpty(id)) throw new TurnStoreError('invalid_input');
    if (this.#turns.has(id)) throw new TurnStoreError('duplicate', id);
    if (!isNonEmpty(input.threadId) || !isNonEmpty(input.botId) || !isNonEmpty(input.initiatorId)) {
      throw new TurnStoreError('invalid_input', id);
    }
    const attempt = input.attempt ?? 1;
    if (!Number.isSafeInteger(attempt) || attempt < 1) throw new TurnStoreError('invalid_input', id);
    const parentTurnId = input.parentTurnId ?? null;
    if (parentTurnId !== null && (!isNonEmpty(parentTurnId) || parentTurnId === id)) {
      throw new TurnStoreError('invalid_input', id);
    }
    const parent = parentTurnId !== null ? (this.#turns.get(parentTurnId) ?? null) : null;
    let rootTurnId: string;
    if (parentTurnId === null) {
      if (input.rootTurnId !== undefined && input.rootTurnId !== id) throw new TurnStoreError('invalid_input', id);
      rootTurnId = id;
    } else {
      const resolvedRoot = input.rootTurnId ?? parent?.rootTurnId;
      if (!isNonEmpty(resolvedRoot)) throw new TurnStoreError('invalid_input', id);
      rootTurnId = resolvedRoot;
    }
    if (input.initiatorBotId !== undefined && input.initiatorBotId !== null && !isNonEmpty(input.initiatorBotId)) {
      throw new TurnStoreError('invalid_input', id);
    }
    const initiatorBotId = input.initiatorBotId ?? parent?.initiatorBotId ?? parent?.botId ?? input.botId;
    const next: TurnRun = Object.freeze({
      id, threadId: input.threadId, botId: input.botId, kind: input.kind, state: 'queued', policy: input.policy,
      rootTurnId, parentTurnId, initiatorId: input.initiatorId, initiatorBotId,
      triggerMessageId: input.triggerMessageId ?? null, replyMessageId: null,
      workflow: input.workflow ?? null, workerTier: input.workerTier ?? null,
      revision: 1, attempt, pid: null, sessionId: input.sessionId ?? null,
      queuedAt: this.#now(), startedAt: null, endedAt: null, error: null,
    });
    return this.#commit(next);
  }

  transition<S extends TurnState>(turnId: string, to: S, patch?: TurnTransitionPatch, expectFrom?: TurnState): TurnRun {
    if (this.#phase !== 'ready') throw new TurnStoreError('lifecycle', turnId, null, to);
    const prev = this.#turns.get(turnId);
    if (!prev) throw new TurnStoreError('not_found', turnId, null, to);
    if ((expectFrom !== undefined && expectFrom !== prev.state) || prev.state === to || !canTransition(prev.state, to)) {
      throw new TurnStoreError('illegal_transition', turnId, prev.state, to);
    }
    const needsError = to === 'failed' || to === 'interrupted';
    const rawErr = patch?.error ?? null;
    if (needsError ? rawErr === null : rawErr !== null) throw new TurnStoreError('invalid_input', turnId, prev.state, to);
    const now = this.#now();
    const terminal = isTerminalState(to);
    const next: TurnRun = Object.freeze({
      ...prev, state: to, revision: prev.revision + 1, pid: null,
      startedAt: to === 'running' ? (prev.startedAt ?? now) : prev.startedAt,
      endedAt: to === 'running' ? null : terminal ? now : null,
      error: terminal && rawErr !== null ? freezeHint(rawErr) : null,
      sessionId: patch?.sessionId !== undefined ? patch.sessionId : prev.sessionId,
      replyMessageId: patch?.replyMessageId !== undefined ? patch.replyMessageId : prev.replyMessageId,
    });
    if (to === 'running') this.#live.begin(next);
    else if (to === 'waiting_approval') {
      const e = this.#live.get(turnId);
      if (e?.phase === 'running') this.#live.park(turnId, e.epoch);
    } else this.#live.end(turnId);
    return this.#commit(next);
  }

  attachPid(turnId: string, pid: number): TurnRun {
    if (this.#phase !== 'ready') throw new TurnStoreError('lifecycle', turnId);
    const prev = this.#turns.get(turnId);
    if (!prev) throw new TurnStoreError('not_found', turnId);
    if (prev.state !== 'running') throw new TurnStoreError('illegal_transition', turnId, prev.state, 'running');
    if (!Number.isSafeInteger(pid) || pid <= 0) throw new TurnStoreError('invalid_input', turnId, prev.state, 'running');
    if (prev.pid === pid) return prev;
    return this.#commit(Object.freeze({ ...prev, pid, revision: prev.revision + 1 }));
  }

  annotate(turnId: string, patch: TurnAnnotation): TurnRun {
    if (this.#phase !== 'ready') throw new TurnStoreError('lifecycle', turnId);
    const prev = this.#turns.get(turnId);
    if (!prev) throw new TurnStoreError('not_found', turnId);
    if (isTerminalState(prev.state)) throw new TurnStoreError('illegal_transition', turnId, prev.state, null);
    const sessionId = patch.sessionId !== undefined ? patch.sessionId : prev.sessionId;
    const replyMessageId = patch.replyMessageId !== undefined ? patch.replyMessageId : prev.replyMessageId;
    if (sessionId === prev.sessionId && replyMessageId === prev.replyMessageId) return prev;
    return this.#commit(Object.freeze({ ...prev, sessionId, replyMessageId, revision: prev.revision + 1 }));
  }

  listActive(filter?: TurnListFilter): readonly TurnRun[] {
    const out: TurnRun[] = [];
    for (const id of this.#active) {
      const t = this.#turns.get(id);
      if (!t) continue;
      if (filter?.threadId !== undefined && t.threadId !== filter.threadId) continue;
      if (filter?.botId !== undefined && t.botId !== filter.botId) continue;
      if (filter?.rootTurnId !== undefined && t.rootTurnId !== filter.rootTurnId) continue;
      out.push(t);
    }
    return Object.freeze(out.sort(compareTurns));
  }

  listByThread(threadId: string): readonly TurnRun[] {
    const ids = this.#byThread.get(threadId);
    if (!ids) return Object.freeze([]);
    const out: TurnRun[] = [];
    for (const id of ids) { const t = this.#turns.get(id); if (t) out.push(t); }
    return Object.freeze(out.sort(compareTurns));
  }

  async reconcileOnStartup(isPidAlive: PidProbe): Promise<ReconcileReport> {
    if (this.#phase !== 'cold') throw new TurnStoreError('lifecycle');
    this.#phase = 'reconciling';
    const loaded = await this.#persistence.load();
    let skipped = 0;
    const deduped = new Map<string, TurnRun>();
    for (const raw of loaded) {
      if (!raw || typeof raw !== 'object' || !isNonEmpty(raw.id) || !isNonEmpty(raw.threadId)
        || !VALID_STATE_SET.has(raw.state) || !Number.isSafeInteger(raw.revision)) { skipped += 1; continue; }
      const prev = deduped.get(raw.id);
      if (prev) { skipped += 1; if (raw.revision <= prev.revision) continue; }
      deduped.set(raw.id, Object.freeze({ ...raw }));
    }
    for (const t of [...deduped.values()].sort(compareTurns)) this.#writeMemory(t);
    const clearedLive = this.#live.clearAll();
    const activeSorted = this.listActive();
    const interrupted: TurnRun[] = []; const resumable: TurnRun[] = [];
    const orphanPids: number[] = []; const waitingApproval: TurnRun[] = [];
    for (const t of activeSorted) {
      if (!RESTART_SET.has(t.state)) { if (t.state === 'waiting_approval') waitingApproval.push(t); continue; }
      let orphan = false;
      if (t.pid !== null) {
        try { orphan = Boolean(isPidAlive(t.pid)); } catch (err) { this.#reportPersistError(err, t); }
      }
      if (orphan && t.pid !== null && !orphanPids.includes(t.pid)) orphanPids.push(t.pid);
      const canResume = (t.sessionId ?? null) !== null;
      const next: TurnRun = Object.freeze({
        ...t, state: 'interrupted', pid: null, endedAt: this.#now(),
        error: freezeHint(this.#interruptHint(t, canResume)), revision: t.revision + 1,
      });
      this.#writeMemory(next);
      interrupted.push(next);
      if (canResume) resumable.push(next);
    }
    this.#phase = 'ready';
    if (interrupted.length > 0) {
      if (this.#persistence.saveMany) {
        try { await this.#persistence.saveMany(interrupted); } catch (err) { this.#reportPersistError(err, null); }
      } else {
        for (const t of interrupted) {
          try { await this.#persistence.save(t); } catch (err) { this.#reportPersistError(err, t); }
        }
      }
    }
    for (const turn of interrupted) this.#bus.publish({ type: 'turn.updated', turn });
    this.#bus.publish({ type: 'resync', reason: 'restart' });
    return Object.freeze({
      interrupted: Object.freeze(interrupted), resumable: Object.freeze(resumable),
      orphanPids: Object.freeze(orphanPids), waitingApproval: Object.freeze(waitingApproval),
      clearedLive: Object.isFrozen(clearedLive) ? clearedLive : Object.freeze([...clearedLive]), skipped,
    });
  }

  #commit(next: TurnRun): TurnRun {
    this.#writeMemory(next);
    this.#persist(next);
    this.#bus.publish({ type: 'turn.updated', turn: next });
    return next;
  }

  #writeMemory(turn: TurnRun): void {
    this.#turns.set(turn.id, turn);
    let set = this.#byThread.get(turn.threadId);
    if (!set) this.#byThread.set(turn.threadId, (set = new Set()));
    set.add(turn.id);
    if (isTerminalState(turn.state)) {
      this.#active.delete(turn.id);
      this.#terminalOrder.delete(turn.id);
      this.#terminalOrder.add(turn.id);
      while (this.#terminalOrder.size > this.#maxTerminal) {
        const oldest = this.#terminalOrder.values().next();
        if (oldest.done) break;
        this.#terminalOrder.delete(oldest.value);
        const evicted = this.#turns.get(oldest.value);
        this.#turns.delete(oldest.value);
        const ts = evicted ? this.#byThread.get(evicted.threadId) : undefined;
        if (evicted && ts && ts.delete(oldest.value) && ts.size === 0) this.#byThread.delete(evicted.threadId);
      }
    } else this.#active.add(turn.id);
  }

  #persist(turn: TurnRun): void {
    let res: void | Promise<void>;
    try { res = this.#persistence.save(turn); } catch (err) { this.#reportPersistError(err, turn); return; }
    if (res !== undefined) Promise.resolve(res).catch((err: unknown) => this.#reportPersistError(err, turn));
  }

  #reportPersistError(error: unknown, turn: TurnRun | null): void {
    try { this.#onPersistError(error, turn); } catch { /* never propagate */ }
  }
}
