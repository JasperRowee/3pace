/**
 * @3pace/kernel in-memory A2A room queue.
 * Fan-out: keyed by `envelope.id` (one `QueueNotice` per receiver turn); dispatchers sending
 * to several targets MUST split the envelope into one per target bot, each with its own id.
 * Invariants: (1) an `envelope.id` is never in >1 room and appears at most once; (2) every
 * `#rooms` array is non-empty and ordered by `enqueuedAt` (non-decreasing); (3) `#roomOf.size`
 * equals total items across all rooms; (4) pure in-memory scheduling (no I/O, timers, or
 * events — caller emits `turn.queued` from `enqueue` and re-emits `list(roomId)` after take
 * or cancel); (5) no `TurnRun` knowledge (`queued -> cancelled` is done via `TurnRunStore`).
 */

import type { A2AEnvelope, QueueHolder, QueueNotice } from './contracts.ts';

/** Current RoomMemberLock holder for a bot (any room), or null if free. */
export type HolderLookup = (botId: string) => QueueHolder | null;
export type FreePredicate = (botId: string) => boolean;

export interface RoomQueueOptions {
  readonly holderOf: HolderLookup;
  /** Injectable clock; default Date.now. */
  readonly now?: () => number;
}

export interface EnqueueInput {
  readonly envelope: A2AEnvelope;
  /** Bot that will run this item; MUST be in envelope.toBotIds. */
  readonly botId: string;
  /** Id of the receiver's already-created `queued` TurnRun (not envelope.turnId, which is the sender's). */
  readonly turnId: string;
  /** Pass the persisted TurnRun.queuedAt when rehydrating after restart; default now(). */
  readonly enqueuedAt?: number;
}

export interface QueuedItem {
  readonly envelope: A2AEnvelope;
  readonly roomId: string;
  readonly botId: string;
  readonly turnId: string;
  readonly enqueuedAt: number;
}

const isNonEmpty = (v: unknown): v is string => typeof v === 'string' && v.length > 0;

export class RoomQueue {
  readonly #rooms = new Map<string, QueuedItem[]>();
  readonly #roomOf = new Map<string, string>();
  readonly #holderOf: HolderLookup;
  readonly #now: () => number;

  constructor(opts: RoomQueueOptions) {
    if (typeof opts?.holderOf !== 'function') throw new TypeError('holderOf must be a function');
    if (opts.now !== undefined && typeof opts.now !== 'function') throw new TypeError('now must be a function');
    this.#holderOf = opts.holderOf;
    this.#now = opts.now ?? Date.now;
  }

  enqueue(input: EnqueueInput): QueueNotice {
    const { envelope, botId, turnId } = input;
    if (!isNonEmpty(envelope?.id) || !isNonEmpty(envelope.roomId) || !isNonEmpty(botId) || !isNonEmpty(turnId)) {
      throw new TypeError('envelope.id, envelope.roomId, botId, and turnId must be non-empty strings');
    }
    if (envelope.kind !== 'request' && envelope.kind !== 'reply' && envelope.kind !== 'summary_reask') {
      throw new TypeError(`Envelope kind "${String(envelope.kind)}" cannot be queued`);
    }
    if (input.enqueuedAt !== undefined && !Number.isFinite(input.enqueuedAt)) {
      throw new TypeError('enqueuedAt must be a finite number');
    }
    const existing = this.noticeFor(envelope.id);
    if (existing !== null) return existing;
    if (!Array.isArray(envelope.toBotIds) || !envelope.toBotIds.includes(botId)) {
      throw new TypeError(`botId "${botId}" must be in envelope.toBotIds`);
    }
    const enqueuedAt = input.enqueuedAt ?? this.#now();
    if (!Number.isFinite(enqueuedAt)) throw new TypeError('enqueuedAt must be a finite number');

    const item: QueuedItem = Object.freeze({ envelope, roomId: envelope.roomId, botId, turnId, enqueuedAt });
    const roomItems = this.#rooms.get(envelope.roomId);
    let insertIdx = roomItems ? roomItems.length : 0;
    if (roomItems) while (insertIdx > 0 && roomItems[insertIdx - 1]!.enqueuedAt > enqueuedAt) insertIdx -= 1;
    const notice = this.#notice(item, insertIdx);
    if (!roomItems) this.#rooms.set(envelope.roomId, [item]);
    else if (insertIdx === roomItems.length) roomItems.push(item);
    else roomItems.splice(insertIdx, 0, item);
    this.#roomOf.set(envelope.id, envelope.roomId);
    return notice;
  }

  /** Caller MUST claim RoomMemberLock for `item.botId` synchronously before calling again. */
  takeNextRunnable(roomId: string, isFree: FreePredicate): QueuedItem | null {
    const roomItems = this.#rooms.get(roomId);
    if (!roomItems) return null;
    for (let i = 0; i < roomItems.length; i += 1) {
      const item = roomItems[i]!;
      if (isFree(item.botId)) {
        roomItems.splice(i, 1);
        if (roomItems.length === 0) this.#rooms.delete(roomId);
        this.#roomOf.delete(item.envelope.id);
        return item;
      }
    }
    return null;
  }

  cancel(envelopeId: string): QueuedItem | null {
    const roomId = this.#roomOf.get(envelopeId);
    const roomItems = roomId !== undefined ? this.#rooms.get(roomId) : undefined;
    if (roomId === undefined || !roomItems) return null;
    const idx = roomItems.findIndex((item) => item.envelope.id === envelopeId);
    if (idx === -1) return null;
    const [removed] = roomItems.splice(idx, 1);
    if (roomItems.length === 0) this.#rooms.delete(roomId);
    this.#roomOf.delete(envelopeId);
    return removed!;
  }

  cancelWhere(pred: (item: QueuedItem) => boolean): readonly QueuedItem[] {
    const removed: QueuedItem[] = [];
    const updates: Array<[roomId: string, kept: QueuedItem[]]> = [];
    for (const [roomId, roomItems] of this.#rooms) {
      const kept = roomItems.filter((item) => (!pred(item) ? true : (removed.push(item), false)));
      if (kept.length !== roomItems.length) updates.push([roomId, kept]);
    }
    for (const item of removed) this.#roomOf.delete(item.envelope.id);
    for (const [roomId, kept] of updates) {
      if (kept.length === 0) this.#rooms.delete(roomId);
      else this.#rooms.set(roomId, kept);
    }
    return Object.freeze(removed);
  }

  noticeFor(envelopeId: string): QueueNotice | null {
    const roomId = this.#roomOf.get(envelopeId);
    const roomItems = roomId !== undefined ? this.#rooms.get(roomId) : undefined;
    if (!roomItems) return null;
    const idx = roomItems.findIndex((item) => item.envelope.id === envelopeId);
    return idx === -1 ? null : this.#notice(roomItems[idx]!, idx);
  }

  list(roomId?: string): readonly QueueNotice[] {
    if (roomId !== undefined) {
      const roomItems = this.#rooms.get(roomId);
      return Object.freeze(roomItems ? roomItems.map((item, idx) => this.#notice(item, idx)) : []);
    }
    const notices: QueueNotice[] = [];
    for (const roomItems of this.#rooms.values()) {
      for (let i = 0; i < roomItems.length; i += 1) notices.push(this.#notice(roomItems[i]!, i));
    }
    return Object.freeze(notices);
  }

  has(envelopeId: string): boolean { return this.#roomOf.has(envelopeId); }
  size(roomId?: string): number {
    return roomId !== undefined ? (this.#rooms.get(roomId)?.length ?? 0) : this.#roomOf.size;
  }

  #notice(item: QueuedItem, index: number): QueueNotice {
    const holder = this.#holderOf(item.botId) ?? null;
    const waitingFor = holder !== null && holder.turnId === item.turnId ? null : holder;
    return Object.freeze({
      turnId: item.turnId, roomId: item.roomId, botId: item.botId,
      position: index + 1, waitingFor, enqueuedAt: item.enqueuedAt,
    });
  }
}
