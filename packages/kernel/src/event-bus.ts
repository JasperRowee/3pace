/**
 * In-process synchronous kernel event bus with bounded ring-buffer replay.
 *
 * Invariants:
 * 1. Strict seq: only the bus sets `seq` and `at`. `seq` is 1, 2, 3, … and is never reset or
 *    reused. If the clock throws, no `seq` is used up (`at` is read before `seq` increments).
 * 2. Ordered delivery: every listener sees events in strictly increasing `seq` order, even on
 *    re-entrant `publish` from inside a listener (queued and delivered after the current event).
 * 3. Isolation: if a listener throws, the error goes to `onListenerError` without affecting
 *    other listeners or the publisher; errors thrown by `onListenerError` itself are swallowed.
 * 4. Bounded memory: at most `capacity` events are kept, dropping oldest first. Event `s` lives
 *    at index `(s - 1) % capacity`, so no head pointer is needed.
 * 5. Honest replay: `replaySince` returns either every event after `seq` or a resync verdict;
 *    it never silently returns a partial slice.
 * 6. Immutable: stamped events are frozen with `Object.freeze`, and each replay returns a new
 *    frozen array.
 */

import type { KernelEvent } from './contracts.ts';

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;
/** Caller payload: any KernelEvent variant minus bus-owned `seq`/`at`. Keeps discriminant narrowing. */
export type KernelEventInput = DistributiveOmit<KernelEvent, 'seq' | 'at'>;
export type KernelEventListener = (event: KernelEvent) => void;
export type Unsubscribe = () => void;
export type KernelReplay =
  | { readonly ok: true; readonly events: readonly KernelEvent[] }
  | { readonly ok: false; readonly reason: 'gap' | 'overflow' | 'restart' };

export interface KernelEventBusOptions {
  readonly capacity?: number;
  readonly now?: () => number;
  readonly instanceId?: string;
  readonly onListenerError?: (error: unknown, event: KernelEvent) => void;
}

export const DEFAULT_EVENT_BUS_CAPACITY = 2048;

interface Subscription {
  readonly listener: KernelEventListener;
  active: boolean;
}

function defaultOnListenerError(error: unknown, event: KernelEvent): void {
  console.error('[kernel/event-bus] listener failed', event.type, event.seq, error);
}

export class KernelEventBus {
  readonly instanceId: string;
  readonly capacity: number;
  readonly #ring: (KernelEvent | undefined)[];
  #lastSeq = 0;
  #subs: readonly Subscription[] = [];
  readonly #pending: KernelEvent[] = [];
  #dispatching = false;
  readonly #now: () => number;
  readonly #onError: (error: unknown, event: KernelEvent) => void;

  constructor(options?: KernelEventBusOptions) {
    const capacity = options?.capacity ?? DEFAULT_EVENT_BUS_CAPACITY;
    if (!Number.isSafeInteger(capacity) || capacity < 1) {
      throw new RangeError(`KernelEventBus: capacity must be a safe integer >= 1 (got ${String(capacity)})`);
    }
    this.capacity = capacity;
    this.instanceId = options?.instanceId ?? globalThis.crypto.randomUUID();
    this.#ring = new Array<KernelEvent | undefined>(capacity);
    this.#now = options?.now ?? Date.now;
    this.#onError = options?.onListenerError ?? defaultOnListenerError;
  }

  get lastSeq(): number { return this.#lastSeq; }
  get oldestSeq(): number { return this.#lastSeq - Math.min(this.#lastSeq, this.capacity) + 1; }
  get listenerCount(): number { return this.#subs.length; }

  publish(input: KernelEventInput): KernelEvent {
    const at = this.#now();
    const seq = ++this.#lastSeq;
    const event = Object.freeze({ ...input, seq, at }) as KernelEvent;
    this.#ring[(seq - 1) % this.capacity] = event;
    this.#pending.push(event);
    if (!this.#dispatching) this.#drain();
    return event;
  }

  subscribe(listener: KernelEventListener): Unsubscribe {
    const sub: Subscription = { listener, active: true };
    this.#subs = [...this.#subs, sub];
    return () => {
      if (!sub.active) return;
      sub.active = false;
      this.#subs = this.#subs.filter((s) => s !== sub);
    };
  }

  replaySince(seq: number): KernelReplay {
    if (!Number.isSafeInteger(seq) || seq < 0) return { ok: false, reason: 'gap' };
    if (seq > this.#lastSeq) return { ok: false, reason: 'restart' };
    if (seq < this.oldestSeq - 1) return { ok: false, reason: 'overflow' };
    const out: KernelEvent[] = [];
    for (let s = seq + 1; s <= this.#lastSeq; s++) {
      const event = this.#ring[(s - 1) % this.capacity];
      if (event !== undefined) out.push(event);
    }
    return { ok: true, events: Object.freeze(out) };
  }

  #drain(): void {
    this.#dispatching = true;
    try {
      for (let i = 0; i < this.#pending.length; i++) {
        const event = this.#pending[i];
        if (event === undefined) continue;
        for (const sub of this.#subs) {
          if (!sub.active) continue;
          try { sub.listener(event); } catch (error) { this.#report(error, event); }
        }
      }
    } finally {
      this.#pending.length = 0;
      this.#dispatching = false;
    }
  }

  #report(error: unknown, event: KernelEvent): void {
    try { this.#onError(error, event); } catch { /* never propagate */ }
  }
}
