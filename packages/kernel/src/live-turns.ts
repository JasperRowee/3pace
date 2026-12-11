/**
 * @3pace/kernel live-turns — synchronous authority for active turn epochs and busy/hot state.
 * Invariants:
 * 1. No ghost busy: a bot is busy only via a running live entry from `begin()`; `accept()` is read-only.
 * 2. Monotonic epochs: strictly increasing across all turns and `clearAll()`; valid for one (turnId, arm).
 * 3. Tombstones only stop re-begins: `accept()` checks `#live`, so tombstone eviction never weakens it.
 * 4. Exact running indexes: `#runningByBot` and `#runningByThread` hold running turns only; empty Sets are deleted.
 * 5. Immutable entries: entries are frozen and replaced on change, never mutated in place.
 * 6. Total methods: no method throws except `begin()`, which throws only on a programming error.
 */

import type { TurnRun } from './contracts.ts';

/** Opaque, process-wide strictly increasing token. Never reset, not even by clearAll(). */
export type TurnEpoch = number & { readonly __turnEpoch: unique symbol };
/** `running` = the stream may emit. `parked` = waiting_approval: the process exited and nothing may emit. */
export type LiveTurnPhase = 'running' | 'parked';
export type LiveTurnIdentity = Pick<TurnRun, 'id' | 'threadId' | 'botId' | 'rootTurnId'>;

export interface LiveTurnEntry {
  readonly turnId: string;
  readonly threadId: string;
  readonly botId: string;
  readonly rootTurnId: string;
  readonly epoch: TurnEpoch;
  readonly phase: LiveTurnPhase;
  /** First begin() for this turnId. A re-arm keeps it. */
  readonly startedAt: number;
}

export interface LiveTurnsSnapshot {
  /** Sorted by startedAt asc, then turnId. */
  readonly turns: readonly LiveTurnEntry[];
  /** Sorted, de-duplicated. Running turns only. */
  readonly busyBotIds: readonly string[];
  readonly hotThreadIds: readonly string[];
}

export interface LiveTurnsOptions { readonly now?: () => number; readonly tombstoneLimit?: number; }

const DEFAULT_TOMBSTONE_LIMIT = 4096;

function compareEntries(a: LiveTurnEntry, b: LiveTurnEntry): number {
  return a.startedAt !== b.startedAt ? a.startedAt - b.startedAt : a.turnId < b.turnId ? -1 : a.turnId > b.turnId ? 1 : 0;
}
function indexKey(map: Map<string, Set<string>>, key: string, turnId: string): void {
  let set = map.get(key);
  if (!set) map.set(key, (set = new Set()));
  set.add(turnId);
}
function unindexKey(map: Map<string, Set<string>>, key: string, turnId: string): void {
  const set = map.get(key);
  if (set && set.delete(turnId) && set.size === 0) map.delete(key);
}

export class LiveTurns {
  static #seq = 0;
  readonly #now: () => number;
  readonly #tombstoneLimit: number;
  readonly #live = new Map<string, LiveTurnEntry>();
  readonly #runningByBot = new Map<string, Set<string>>();
  readonly #runningByThread = new Map<string, Set<string>>();
  readonly #tombstones = new Set<string>();

  constructor(opts?: LiveTurnsOptions) {
    this.#now = opts?.now ?? (() => Date.now());
    const rawLimit = opts?.tombstoneLimit ?? DEFAULT_TOMBSTONE_LIMIT;
    this.#tombstoneLimit = Number.isFinite(rawLimit) ? Math.max(1, Math.floor(rawLimit)) : DEFAULT_TOMBSTONE_LIMIT;
  }

  begin(turn: LiveTurnIdentity): TurnEpoch {
    const { id, threadId, botId, rootTurnId } = turn;
    this.#assertCanBegin(id, threadId, botId, rootTurnId);
    const existing = this.#live.get(id);
    let startedAt: number;
    if (existing) {
      startedAt = existing.startedAt;
    } else {
      const now = this.#now.call(undefined);
      this.#assertCanBegin(id, threadId, botId, rootTurnId);
      startedAt = this.#live.get(id)?.startedAt ?? now;
    }
    const epoch = LiveTurns.#nextEpoch();
    const entry: LiveTurnEntry = Object.freeze({
      turnId: id, threadId, botId, rootTurnId,
      epoch, phase: 'running', startedAt,
    });
    this.#live.set(id, entry);
    this.#index(entry);
    return epoch;
  }

  park(turnId: string, epoch: TurnEpoch): boolean {
    const existing = this.#live.get(turnId);
    if (!existing || existing.phase !== 'running' || existing.epoch !== epoch) return false;
    const parked: LiveTurnEntry = Object.freeze({
      turnId: existing.turnId, threadId: existing.threadId, botId: existing.botId, rootTurnId: existing.rootTurnId,
      epoch: LiveTurns.#nextEpoch(), phase: 'parked', startedAt: existing.startedAt,
    });
    this.#live.set(turnId, parked);
    this.#unindex(existing);
    return true;
  }

  end(turnId: string, epoch?: TurnEpoch): LiveTurnEntry | null {
    const existing = this.#live.get(turnId);
    if (epoch !== undefined && existing?.epoch !== epoch) return null;
    if (existing) {
      this.#live.delete(turnId);
      this.#unindex(existing);
    }
    this.#tombstone(turnId);
    return existing ?? null;
  }

  accept(turnId: string, epoch: TurnEpoch): boolean {
    const entry = this.#live.get(turnId);
    return entry !== undefined && entry.phase === 'running' && entry.epoch === epoch;
  }

  isBotBusy(botId: string): boolean { return (this.#runningByBot.get(botId)?.size ?? 0) > 0; }
  get(turnId: string): LiveTurnEntry | null { return this.#live.get(turnId) ?? null; }

  isThreadHot(threadId: string, rootTurnId?: string): boolean {
    const turnIds = this.#runningByThread.get(threadId);
    if (!turnIds || turnIds.size === 0) return false;
    if (rootTurnId === undefined) return true;
    for (const turnId of turnIds) if (this.#live.get(turnId)?.rootTurnId === rootTurnId) return true;
    return false;
  }

  snapshot(): LiveTurnsSnapshot {
    return Object.freeze({
      turns: Object.freeze([...this.#live.values()].sort(compareEntries)),
      busyBotIds: Object.freeze([...this.#runningByBot.keys()].sort()),
      hotThreadIds: Object.freeze([...this.#runningByThread.keys()].sort()),
    });
  }

  clearAll(): readonly LiveTurnEntry[] {
    const entries = [...this.#live.values()].sort(compareEntries);
    this.#live.clear();
    this.#runningByBot.clear();
    this.#runningByThread.clear();
    for (const entry of entries) this.#tombstone(entry.turnId);
    return Object.freeze(entries);
  }

  static #nextEpoch(): TurnEpoch { return ++LiveTurns.#seq as TurnEpoch; }

  #assertCanBegin(id: string, threadId: string, botId: string, rootTurnId: string): void {
    if (this.#tombstones.has(id)) throw new Error(`live-turns: turn ${id} already ended`);
    const existing = this.#live.get(id);
    if (existing && (existing.threadId !== threadId || existing.botId !== botId || existing.rootTurnId !== rootTurnId)) {
      throw new Error(`live-turns: turn ${id} identity mismatch`);
    }
  }

  #index(e: LiveTurnEntry): void { indexKey(this.#runningByBot, e.botId, e.turnId); indexKey(this.#runningByThread, e.threadId, e.turnId); }
  #unindex(e: LiveTurnEntry): void { unindexKey(this.#runningByBot, e.botId, e.turnId); unindexKey(this.#runningByThread, e.threadId, e.turnId); }

  #tombstone(turnId: string): void {
    this.#tombstones.delete(turnId);
    this.#tombstones.add(turnId);
    while (this.#tombstones.size > this.#tombstoneLimit) {
      const oldest = this.#tombstones.values().next();
      if (oldest.done) break;
      this.#tombstones.delete(oldest.value);
    }
  }
}
