/**
 * Bounded LRU of decoded frames keyed by presentation timestamp (µs). VideoFrames hold GPU / decoder memory, so
 * every frame that leaves the cache — evicted, replaced or cleared — is closed exactly once.
 */
export interface ClosableFrame {
  readonly timestamp: number;
  close(): void;
}

export class FrameCache<T extends ClosableFrame> {
  private readonly frames = new Map<number, T>();

  constructor(private readonly max = 60) {}

  get size(): number {
    return this.frames.size;
  }

  put(frame: T): void {
    const prev = this.frames.get(frame.timestamp);
    if (prev) {
      this.frames.delete(frame.timestamp);
      if (prev !== frame) prev.close();
    }
    this.frames.set(frame.timestamp, frame);
    while (this.frames.size > this.max) {
      const oldest = this.frames.keys().next().value as number;
      const f = this.frames.get(oldest)!;
      this.frames.delete(oldest);
      f.close();
    }
  }

  /** Exact hit (marks it most recently used). */
  get(ts: number): T | undefined {
    const f = this.frames.get(ts);
    if (f) {
      this.frames.delete(ts);
      this.frames.set(ts, f);
    }
    return f;
  }

  /** Latest frame at or before `ts` (what should be on screen at that time). */
  bestAtOrBefore(ts: number): T | undefined {
    let best: T | undefined;
    for (const f of this.frames.values()) if (f.timestamp <= ts && (!best || f.timestamp > best.timestamp)) best = f;
    return best;
  }

  clear(): void {
    for (const f of this.frames.values()) f.close();
    this.frames.clear();
  }
}
