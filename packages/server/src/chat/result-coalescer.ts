export const COALESCE_WINDOW_MS = 60_000;

const STUCK_THRESHOLD_MS = 300_000;

export type ResultUrgency = "urgent" | "normal";
export type UrgentReason = "failed" | "stuck" | "approval_required";

export interface BackgroundResult {
  id: string;
  threadId: string;
  botId: string;
  /** Latest-wins dedupe key, e.g. a taskId or `${runId}`. */
  dedupeKey: string;
  urgency: ResultUrgency;
  urgentReason?: UrgentReason;
  summary: string;
  createdAt: number;
}

export interface CoalescerDeps {
  /** True when the user is actively watching or waiting on this thread (focused UI, or a turn in flight that they triggered). */
  isUserActivelyWatching: (threadId: string) => boolean;
  /** True when the result is superseded, e.g. the task was retargeted or cancelled, or a newer run exists. */
  isObsolete?: (r: BackgroundResult) => boolean;
  emit: (
    threadId: string,
    batch: BackgroundResult[],
    meta: { reason: "urgent" | "watching" | "window_flush" | "manual_flush" },
  ) => void;
  windowMs?: number;
  setTimer?: typeof setTimeout;
  clearTimer?: typeof clearTimeout;
  /** Audit trail for silent drops. */
  onDrop?: (r: BackgroundResult, reason: "obsolete" | "superseded") => void;
}

interface ThreadBucket {
  items: Map<string, BackgroundResult>;
  timer: ReturnType<typeof setTimeout> | null;
}

export function classifyResultUrgency(input: {
  phase?: string;
  stuckMs?: number;
  needsApproval?: boolean;
}): { urgency: ResultUrgency; urgentReason?: UrgentReason } {
  const phase = typeof input.phase === "string" ? input.phase.trim().toLowerCase() : "";
  if (phase === "failed" || phase === "error") {
    return { urgency: "urgent", urgentReason: "failed" };
  }
  if (typeof input.stuckMs === "number" && input.stuckMs >= STUCK_THRESHOLD_MS) {
    return { urgency: "urgent", urgentReason: "stuck" };
  }
  if (input.needsApproval === true) {
    return { urgency: "urgent", urgentReason: "approval_required" };
  }
  return { urgency: "normal" };
}

export class ResultCoalescer {
  private readonly deps: CoalescerDeps;
  private readonly windowMs: number;
  private readonly buckets = new Map<string, ThreadBucket>();
  private disposed = false;

  constructor(deps: CoalescerDeps) {
    this.deps = deps;
    this.windowMs = deps.windowMs ?? COALESCE_WINDOW_MS;
  }

  private scheduleTimer(fn: () => void, ms: number): ReturnType<typeof setTimeout> {
    if (this.deps.setTimer) {
      return this.deps.setTimer(fn, ms);
    }
    return globalThis.setTimeout(fn, ms);
  }

  private cancelTimer(timer: ReturnType<typeof setTimeout>): void {
    if (this.deps.clearTimer) {
      this.deps.clearTimer(timer);
      return;
    }
    globalThis.clearTimeout(timer);
  }

  private removeSupersededFromBuffer(threadId: string, dedupeKey: string): void {
    const bucket = this.buckets.get(threadId);
    if (!bucket) return;
    const existing = bucket.items.get(dedupeKey);
    if (!existing) return;
    bucket.items.delete(dedupeKey);
    this.deps.onDrop?.(existing, "superseded");
    if (bucket.items.size === 0) {
      if (bucket.timer !== null) {
        this.cancelTimer(bucket.timer);
      }
      this.buckets.delete(threadId);
    }
  }

  submit(r: BackgroundResult): "emitted_now" | "buffered" | "dropped_obsolete" {
    // 1. Obsolete check
    if (this.deps.isObsolete?.(r)) {
      this.deps.onDrop?.(r, "obsolete");
      return "dropped_obsolete";
    }

    // 2. Urgent results bypass the buffer immediately
    if (r.urgency === "urgent") {
      this.removeSupersededFromBuffer(r.threadId, r.dedupeKey);
      this.deps.emit(r.threadId, [r], { reason: "urgent" });
      return "emitted_now";
    }

    // 3. Actively watching user gets immediate emission
    if (this.deps.isUserActivelyWatching(r.threadId)) {
      this.removeSupersededFromBuffer(r.threadId, r.dedupeKey);
      this.deps.emit(r.threadId, [r], { reason: "watching" });
      return "emitted_now";
    }

    // 4. Buffer per thread with latest-wins dedupe and fixed window from first insert
    let bucket = this.buckets.get(r.threadId);
    if (!bucket) {
      bucket = { items: new Map<string, BackgroundResult>(), timer: null };
      this.buckets.set(r.threadId, bucket);
    }

    const prev = bucket.items.get(r.dedupeKey);
    if (prev) {
      this.deps.onDrop?.(prev, "superseded");
    }
    bucket.items.set(r.dedupeKey, r);

    if (bucket.timer === null) {
      bucket.timer = this.scheduleTimer(() => {
        this.flushInternal(r.threadId, "window_flush");
      }, this.windowMs);
    }

    return "buffered";
  }

  private flushInternal(
    threadId: string,
    reason: "window_flush" | "manual_flush",
  ): number {
    if (this.disposed) return 0;
    const bucket = this.buckets.get(threadId);
    if (!bucket) return 0;

    if (bucket.timer !== null) {
      this.cancelTimer(bucket.timer);
    }
    this.buckets.delete(threadId);

    const batch: BackgroundResult[] = [];
    for (const item of bucket.items.values()) {
      if (this.deps.isObsolete?.(item)) {
        this.deps.onDrop?.(item, "obsolete");
        continue;
      }
      batch.push(item);
    }

    if (batch.length === 0) return 0;

    batch.sort((a, b) => a.createdAt - b.createdAt);
    this.deps.emit(threadId, batch, { reason });
    return batch.length;
  }

  flush(threadId: string, reason: "manual_flush" = "manual_flush"): number {
    return this.flushInternal(threadId, reason);
  }

  flushAll(): number {
    let total = 0;
    for (const threadId of [...this.buckets.keys()]) {
      total += this.flushInternal(threadId, "manual_flush");
    }
    return total;
  }

  pending(threadId: string): BackgroundResult[] {
    const bucket = this.buckets.get(threadId);
    if (!bucket) return [];
    return [...bucket.items.values()].sort((a, b) => a.createdAt - b.createdAt);
  }

  dispose(): void {
    this.disposed = true;
    for (const bucket of this.buckets.values()) {
      if (bucket.timer !== null) {
        const timer = bucket.timer;
        bucket.timer = null;
        try {
          this.cancelTimer(timer);
        } catch {
          // ensure remaining timers and internal maps are still cleared safely
        }
      }
      bucket.items.clear();
    }
    this.buckets.clear();
  }
}
