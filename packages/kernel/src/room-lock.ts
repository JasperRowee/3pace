/**
 * @3pace/kernel process-wide per-bot room exclusivity lock.
 * Synchronous, dependency-free, and event-free: one holder `{ turnId, roomId, botId }`
 * per bot across all rooms, with multi-bot turn indexing for terminal cleanup.
 */

import type { QueueHolder } from './contracts.ts';

export type RoomClaimResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly heldBy: QueueHolder };

const OK: RoomClaimResult = Object.freeze({ ok: true });
const EMPTY_BOT_IDS: readonly string[] = Object.freeze([]);

function assertNonEmptyString(value: unknown, name: string): asserts value is string {
  if (typeof value !== 'string' || value.length === 0) {
    throw new TypeError(`RoomMemberLock: ${name} must be a non-empty string`);
  }
}

export class RoomMemberLock {
  static readonly #byBot = new Map<string, QueueHolder>();
  static readonly #byTurn = new Map<string, Set<string>>();

  tryClaim(botId: string, roomId: string, turnId: string): RoomClaimResult {
    assertNonEmptyString(botId, 'botId');
    assertNonEmptyString(roomId, 'roomId');
    assertNonEmptyString(turnId, 'turnId');

    const held = RoomMemberLock.#byBot.get(botId);
    if (held !== undefined) {
      if (held.turnId === turnId && held.roomId === roomId) {
        return OK;
      }
      return Object.freeze({ ok: false, heldBy: held });
    }

    const holder: QueueHolder = Object.freeze({ turnId, roomId, botId });
    RoomMemberLock.#byBot.set(botId, holder);
    let bots = RoomMemberLock.#byTurn.get(turnId);
    if (bots === undefined) {
      bots = new Set<string>();
      RoomMemberLock.#byTurn.set(turnId, bots);
    }
    bots.add(botId);
    return OK;
  }

  /** Frees `botId` iff currently held by `turnId`. Idempotent; returns `true` iff freed. */
  release(botId: string, turnId: string): boolean {
    const held = RoomMemberLock.#byBot.get(botId);
    if (held === undefined || held.turnId !== turnId) {
      return false;
    }
    RoomMemberLock.#drop(held);
    return true;
  }

  /** Frees every bot currently held by `turnId` and returns the frozen list of freed botIds. */
  releaseTurn(turnId: string): readonly string[] {
    const snapshot = [...(RoomMemberLock.#byTurn.get(turnId) ?? [])];
    if (snapshot.length === 0) {
      return EMPTY_BOT_IDS;
    }
    const freed: string[] = [];
    for (const botId of snapshot) {
      const held = RoomMemberLock.#byBot.get(botId);
      if (held !== undefined && held.turnId === turnId) {
        RoomMemberLock.#drop(held);
        freed.push(botId);
      }
    }
    return freed.length === 0 ? EMPTY_BOT_IDS : Object.freeze(freed);
  }

  holderOf(botId: string): QueueHolder | null {
    return RoomMemberLock.#byBot.get(botId) ?? null;
  }

  reset(): void {
    RoomMemberLock.#byBot.clear();
    RoomMemberLock.#byTurn.clear();
  }

  static #drop(holder: QueueHolder): void {
    RoomMemberLock.#byBot.delete(holder.botId);
    const bots = RoomMemberLock.#byTurn.get(holder.turnId);
    if (bots !== undefined) {
      bots.delete(holder.botId);
      if (bots.size === 0) {
        RoomMemberLock.#byTurn.delete(holder.turnId);
      }
    }
  }
}
