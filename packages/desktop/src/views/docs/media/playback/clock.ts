/**
 * The ONE master clock of the editor preview: the AudioContext's sample clock. Scheduled audio buffers play exactly
 * on it; video (WebCodecs frames or a fallback media element) follows it, corrected beyond 40 ms.
 */

/** Seconds, monotonic (AudioContext.currentTime). */
export interface TimeSource {
  now(): number;
}

export const DRIFT_TOLERANCE_MS = 40;

export function audioContextTime(ctx: { currentTime: number }): TimeSource {
  return { now: () => ctx.currentTime };
}

export class PlaybackClock {
  private anchorMs = 0;
  private anchorSec = 0;
  private running = false;

  constructor(private readonly source: TimeSource) {}

  /** Starts at timeline `fromMs` when the source reaches `atSec` (a small lead lets scheduled audio line up). */
  start(fromMs: number, atSec: number = this.source.now()): void {
    this.anchorMs = fromMs;
    this.anchorSec = atSec;
    this.running = true;
  }

  /** Freezes and returns the current position. */
  pause(): number {
    const t = this.timeMs();
    this.running = false;
    this.anchorMs = t;
    return t;
  }

  seek(ms: number): void {
    this.anchorMs = ms;
    this.anchorSec = this.source.now();
  }

  get playing(): boolean {
    return this.running;
  }

  timeMs(): number {
    return this.timeAt(this.source.now());
  }

  /** Timeline position the clock will show at source time `sec` (for scheduling a buffer that starts later). */
  timeAt(sec: number): number {
    if (!this.running) return this.anchorMs;
    return this.anchorMs + Math.max(0, sec - this.anchorSec) * 1000;
  }
}

/** Target element time (s) when an element drifted beyond the tolerance from the clock, else null. */
export function driftCorrection(elementSec: number, clockMs: number, toleranceMs = DRIFT_TOLERANCE_MS): number | null {
  return Math.abs(elementSec * 1000 - clockMs) > toleranceMs ? clockMs / 1000 : null;
}
