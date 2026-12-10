/**
 * Frame-accurate video frames through WebCodecs: our MP4 index → EncodedVideoChunks → VideoDecoder → a bounded
 * VideoFrame cache. Seeking starts at the preceding key frame; playing forward keeps feeding the same decoder
 * (no reset), so a real-time scrub / playback decodes each sample once. Requests are serialized.
 */
import { FrameCache, type ClosableFrame } from "./frameCache.ts";
import type { ByteSource, Mp4VideoIndex } from "./mp4Index.ts";

export interface DecoderLike {
  configure(config: unknown): void;
  decode(chunk: unknown): void;
  flush(): Promise<void>;
  reset(): void;
  close(): void;
}

export interface WebCodecsDeps<F extends ClosableFrame> {
  createDecoder: (output: (frame: F) => void, error: (e: unknown) => void) => DecoderLike;
  makeChunk: (init: { type: "key" | "delta"; timestamp: number; duration: number; data: Uint8Array }) => unknown;
  cache?: FrameCache<F>;
}

/** Samples decoded past the target so B-frame reordering can release it. */
const LOOKAHEAD = 8;
const WAIT_MS = 2000;

export function webCodecsSupported(): boolean {
  return typeof globalThis !== "undefined" && typeof (globalThis as { VideoDecoder?: unknown }).VideoDecoder === "function" && typeof (globalThis as { EncodedVideoChunk?: unknown }).EncodedVideoChunk === "function";
}

export class WebCodecsVideoSource<F extends ClosableFrame = ClosableFrame> {
  private readonly cache: FrameCache<F>;
  private decoder: DecoderLike | null = null;
  /** next sample (decode order) to feed; -1 = needs a key frame */
  private next = -1;
  private readonly byPresentation: number[];
  private queue: Promise<unknown> = Promise.resolve();
  private waiters: Array<() => void> = [];
  private closed = false;
  /** a freshly configured decoder needs no reset before its first key frame */
  private dirty = false;

  constructor(
    private readonly index: Mp4VideoIndex,
    private readonly src: ByteSource,
    private readonly deps: WebCodecsDeps<F>,
  ) {
    this.cache = deps.cache ?? new FrameCache<F>(60);
    this.byPresentation = index.samples.map((_, i) => i).sort((a, b) => index.samples[a]!.ctsUs - index.samples[b]!.ctsUs);
  }

  /** The frame on screen at source time `srcMs` (null before the first frame / after close). */
  frameAt(srcMs: number): Promise<F | null> {
    const job = this.queue.then(() => this.decodeTo(Math.round(srcMs * 1000)));
    this.queue = job.catch(() => undefined);
    return job;
  }

  /** Synchronous best frame already decoded (for drawing every animation frame without waiting). */
  peek(srcMs: number): F | undefined {
    return this.cache.bestAtOrBefore(Math.round(srcMs * 1000));
  }

  close(): void {
    this.closed = true;
    this.cache.clear();
    try {
      this.decoder?.close();
    } catch {
      /* already closed */
    }
    this.decoder = null;
    for (const w of this.waiters.splice(0)) w();
  }

  private ensureDecoder(): DecoderLike {
    if (!this.decoder) {
      this.decoder = this.deps.createDecoder(
        (frame) => {
          if (this.closed) return frame.close();
          this.cache.put(frame);
          for (const w of this.waiters.splice(0)) w();
        },
        () => {
          // a decoder error closes it: the next request builds a fresh one from a key frame
          this.decoder = null;
          this.dirty = false;
          this.next = -1;
          for (const w of this.waiters.splice(0)) w();
        },
      );
      this.configure();
    }
    return this.decoder;
  }

  private configure(): void {
    this.decoder!.configure({ codec: this.index.codec, description: this.index.description, codedWidth: this.index.codedWidth, codedHeight: this.index.codedHeight, optimizeForLatency: true });
  }

  private target(us: number): number {
    // largest presentation time <= us
    let lo = 0;
    let hi = this.byPresentation.length - 1;
    let hit = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (this.index.samples[this.byPresentation[mid]!]!.ctsUs <= us) {
        hit = mid;
        lo = mid + 1;
      } else hi = mid - 1;
    }
    return this.byPresentation[Math.max(0, hit)]!;
  }

  private async decodeTo(us: number): Promise<F | null> {
    if (this.closed) return null;
    const d = this.target(us);
    const want = this.index.samples[d]!.ctsUs;
    const hit = this.cache.get(want);
    if (hit) return hit;
    let key = d;
    while (key > 0 && !this.index.samples[key]!.key) key -= 1;
    const decoder = this.ensureDecoder();
    // continue forward from where the decoder is, unless the target is behind it / in another GOP / too far ahead
    const continuing = this.next > key && this.next <= d + LOOKAHEAD;
    if (!continuing) {
      if (this.dirty) {
        decoder.reset();
        this.configure();
      }
      this.next = key;
    }
    this.dirty = true;
    const last = Math.min(this.index.samples.length - 1, d + LOOKAHEAD);
    for (; this.next <= last; this.next += 1) {
      const s = this.index.samples[this.next]!;
      const data = await this.src.read(s.offset, s.size);
      if (this.closed) return null;
      decoder.decode(this.deps.makeChunk({ type: s.key ? "key" : "delta", timestamp: s.ctsUs, duration: s.durUs, data }));
    }
    if (this.next >= this.index.samples.length) {
      await decoder.flush();
      this.next = -1; // after a flush the decoder needs a key frame again
    }
    const deadline = Date.now() + WAIT_MS;
    while (!this.cache.get(want) && !this.closed && Date.now() < deadline) {
      await new Promise<void>((resolve) => {
        const t = setTimeout(resolve, 50);
        this.waiters.push(() => {
          clearTimeout(t);
          resolve();
        });
      });
    }
    return this.cache.get(want) ?? this.cache.bestAtOrBefore(us) ?? null;
  }
}

/** Browser wiring (Electron / Chromium): real VideoDecoder + EncodedVideoChunk. */
export function browserWebCodecsDeps(): WebCodecsDeps<VideoFrame> {
  return {
    createDecoder: (output, error) => new VideoDecoder({ output, error }) as unknown as DecoderLike,
    makeChunk: (init) => new EncodedVideoChunk(init),
  };
}
