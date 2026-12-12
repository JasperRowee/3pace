import { EventEmitter } from "node:events";

export const ALLOWED_VOICE_SAMPLE_RATES = new Set<number>([8000, 16000, 24000, 44100, 48000]);
export const MAX_VOICE_FRAME_BYTES = 256 * 1024;
export const MAX_VOICE_UTTERANCE_BYTES = 4 * 1024 * 1024;
export const MAX_PENDING_FINAL_TRANSCRIPTIONS = 2;

export function isAllowedVoiceSampleRate(sampleRate: number): boolean {
  return Number.isInteger(sampleRate) && ALLOWED_VOICE_SAMPLE_RATES.has(sampleRate);
}

export interface AudioFrame { pcm16: Int16Array; sampleRate: number; timestampMs: number; }
export type VadState = "silence" | "speech" | "endpoint";
export type VoiceStreamEvent =
  | { type: "vad"; state: VadState; atMs: number }
  | { type: "partial_transcript"; text: string; seq: number; utteranceId: number }
  | { type: "final_transcript"; text: string; utteranceId: number; durationMs: number }
  | { type: "barge_in"; utteranceId: number; reason: string }
  | { type: "error"; error: Error; stage: "partial" | "final" | "frame" };

export interface VoiceTranscriberAdapter {
  transcribePartial(pcm16: Int16Array, sampleRate: number, signal: AbortSignal): Promise<string>;
  transcribeFinal(pcm16: Int16Array, sampleRate: number, signal: AbortSignal): Promise<string>;
}

export interface EnergyVadOptions {
  speechThreshold?: number; releaseRatio?: number; minSpeechMs?: number; silenceEndpointMs?: number;
}
export interface VoiceStreamOptions extends EnergyVadOptions {
  adapter: VoiceTranscriberAdapter;
  sampleRate?: number; partialIntervalMs?: number; preRollMs?: number; maxUtteranceMs?: number;
  maxFrameBytes?: number; maxUtteranceBytes?: number;
}

export function encodePcm16ToWav(pcm16: Int16Array, sampleRate = 16000): Buffer {
  const numChannels = 1;
  const bitsPerSample = 16;
  const dataBytes = pcm16.length * 2;
  const buf = Buffer.allocUnsafe(44 + dataBytes);
  buf.write("RIFF", 0, "ascii");
  buf.writeUInt32LE(36 + dataBytes, 4);
  buf.write("WAVE", 8, "ascii");
  buf.write("fmt ", 12, "ascii");
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20); // PCM
  buf.writeUInt16LE(numChannels, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * numChannels * (bitsPerSample / 8), 28);
  buf.writeUInt16LE(numChannels * (bitsPerSample / 8), 32);
  buf.writeUInt16LE(bitsPerSample, 34);
  buf.write("data", 36, "ascii");
  buf.writeUInt32LE(dataBytes, 40);
  for (let i = 0; i < pcm16.length; i++) {
    buf.writeInt16LE(pcm16[i] ?? 0, 44 + i * 2);
  }
  return buf;
}

export type VoiceTranscribeFn = (input: {
  audioBuffer?: Buffer;
  mimeType?: string;
  language?: string;
}) => Promise<{ ok: boolean; text: string; error?: string }>;

export function createVoiceTranscriberAdapter(
  transcribeFn: VoiceTranscribeFn,
  opts?: { language?: string },
): VoiceTranscriberAdapter {
  const run = async (pcm16: Int16Array, sampleRate: number, signal: AbortSignal): Promise<string> => {
    if (signal.aborted || pcm16.length === 0) return "";
    const wav = encodePcm16ToWav(pcm16, sampleRate);
    const res = await transcribeFn({
      audioBuffer: wav,
      mimeType: "audio/wav",
      language: opts?.language,
    });
    if (signal.aborted) return "";
    if (!res.ok) {
      throw new Error(res.error || "voice_transcribe_failed");
    }
    return (res.text || "").trim();
  };
  return {
    transcribePartial: run,
    transcribeFinal: run,
  };
}

export function serializeVoiceStreamEvent(ev: VoiceStreamEvent): Record<string, unknown> {
  if (ev.type === "error") {
    return {
      type: "error",
      stage: ev.stage,
      error: ev.error instanceof Error ? ev.error.message : String(ev.error),
    };
  }
  return { ...ev };
}

export function computeFrameRms(pcm16: Int16Array): number {
  if (pcm16.length === 0) return 0;
  let sumSq = 0;
  for (let i = 0; i < pcm16.length; i++) {
    const norm = (pcm16[i] ?? 0) / 32768;
    sumSq += norm * norm;
  }
  return Math.sqrt(sumSq / pcm16.length);
}

export class EnergyVadDetector {
  private readonly speechThreshold: number;
  private readonly releaseThreshold: number;
  private readonly minSpeechMs: number;
  private readonly silenceEndpointMs: number;
  private _state: VadState = "silence";
  private speechAccMs = 0;
  private silenceAccMs = 0;

  constructor(options: EnergyVadOptions = {}) {
    this.speechThreshold = options.speechThreshold ?? 0.02;
    this.releaseThreshold = this.speechThreshold * (options.releaseRatio ?? 0.6);
    this.minSpeechMs = options.minSpeechMs ?? 120;
    this.silenceEndpointMs = options.silenceEndpointMs ?? 600;
  }

  get state(): VadState { return this._state; }

  push(rms: number, frameMs: number): VadState | null {
    const dt = frameMs > 0 ? frameMs : 0;
    if (this._state === "endpoint") this.reset();
    if (this._state === "silence") {
      if (rms >= this.speechThreshold) {
        this.speechAccMs += dt;
        if (this.speechAccMs >= this.minSpeechMs) return this.transition("speech");
      } else if (rms < this.releaseThreshold) this.speechAccMs = 0;
      return null;
    }
    if (rms < this.releaseThreshold) {
      this.silenceAccMs += dt;
      if (this.silenceAccMs >= this.silenceEndpointMs) return this.transition("endpoint");
    } else this.silenceAccMs = 0;
    return null;
  }

  reset(): void { this._state = "silence"; this.speechAccMs = this.silenceAccMs = 0; }
  private transition(next: VadState): VadState { this._state = next; this.speechAccMs = this.silenceAccMs = 0; return next; }
}

function concatPcm16(chunks: readonly Int16Array[]): Int16Array {
  let total = 0;
  for (const c of chunks) total += c.length;
  const out = new Int16Array(total);
  let offset = 0;
  for (const c of chunks) { out.set(c, offset); offset += c.length; }
  return out;
}

const isAbortError = (err: unknown): boolean =>
  typeof err === "object" && err !== null && "name" in err && err.name === "AbortError";
const toError = (err: unknown): Error => (err instanceof Error ? err : new Error(String(err)));
const safeCall = <T>(fn: () => Promise<T>): Promise<T> => {
  try { return fn(); } catch (err) { return Promise.reject(err); }
};

interface PendingFinalJob {
  pcm16: Int16Array;
  utteranceId: number;
  durationMs: number;
}

export class VoiceStreamSession extends EventEmitter {
  private readonly adapter: VoiceTranscriberAdapter;
  private readonly sampleRate: number;
  private readonly partialIntervalMs: number;
  private readonly maxPreRollSamples: number;
  private readonly maxUtteranceMs: number;
  private readonly maxFrameBytes: number;
  private readonly maxUtteranceBytes: number;
  private readonly vad: EnergyVadDetector;
  private activeFinalCtrl: AbortController | null = null;
  private activeFinal: Promise<void> | null = null;
  private pendingFinals: PendingFinalJob[] = [];
  private flushWaiters: Array<() => void> = [];
  private preRoll: Int16Array[] = [];
  private chunks: Int16Array[] = [];
  private preRollSamples = 0;
  private utteranceBytes = 0;
  private utteranceMs = 0;
  private utteranceId = 0;
  private partialGen = 0;
  private partialCtrl = new AbortController();
  private partialInFlight = false;
  private lastPartialAt = 0;
  private partialSeq = 0;
  private lastEmittedSeq = 0;
  private disposed = false;

  constructor(options: VoiceStreamOptions) {
    super();
    const sr = options.sampleRate ?? 16000;
    if (!isAllowedVoiceSampleRate(sr)) {
      throw new RangeError(`Unsupported sample rate: ${sr}`);
    }
    this.adapter = options.adapter;
    this.sampleRate = sr;
    this.partialIntervalMs = options.partialIntervalMs ?? 300;
    this.maxFrameBytes =
      typeof options.maxFrameBytes === "number" && Number.isFinite(options.maxFrameBytes) && options.maxFrameBytes > 0
        ? Math.min(Math.trunc(options.maxFrameBytes), MAX_VOICE_FRAME_BYTES)
        : MAX_VOICE_FRAME_BYTES;
    this.maxUtteranceBytes =
      typeof options.maxUtteranceBytes === "number" &&
      Number.isFinite(options.maxUtteranceBytes) &&
      options.maxUtteranceBytes > 0
        ? Math.min(Math.trunc(options.maxUtteranceBytes), MAX_VOICE_UTTERANCE_BYTES)
        : MAX_VOICE_UTTERANCE_BYTES;
    const clampedPreRollMs = Math.max(0, Math.min(options.preRollMs ?? 200, 2000));
    this.maxPreRollSamples = Math.min(
      Math.floor((clampedPreRollMs / 1000) * this.sampleRate),
      Math.floor(this.maxUtteranceBytes / 2),
    );
    this.maxUtteranceMs = Math.max(500, Math.min(options.maxUtteranceMs ?? 30000, 60000));
    this.vad = new EnergyVadDetector(options);
  }

  pushFrame(frame: AudioFrame): void {
    if (this.disposed || frame.pcm16.length === 0) return;
    if (frame.pcm16.byteLength > this.maxFrameBytes) {
      this.emitEvent({
        type: "error",
        error: new Error(`Frame too large: ${frame.pcm16.byteLength} bytes exceeds ${this.maxFrameBytes}`),
        stage: "frame",
      });
      return;
    }
    if (frame.sampleRate !== this.sampleRate) {
      this.emitEvent({ type: "error", error: new Error(`Sample rate mismatch: expected ${this.sampleRate}, got ${frame.sampleRate}`), stage: "frame" });
      return;
    }
    const frameMs = (frame.pcm16.length / this.sampleRate) * 1000;
    const transition = this.vad.push(computeFrameRms(frame.pcm16), frameMs);
    if (transition === "speech") {
      this.utteranceId += 1;
      this.chunks = this.preRoll;
      this.utteranceBytes = this.preRollSamples * 2;
      this.preRoll = [];
      this.preRollSamples = this.utteranceMs = this.lastPartialAt = 0;
      this.emitEvent({ type: "vad", state: "speech", atMs: frame.timestampMs });
      if (this.disposed) return;
    } else if (transition === "endpoint") { this.endUtterance(frame.timestampMs); return; }
    if (this.vad.state === "speech") {
      const remainingBytes = this.maxUtteranceBytes - this.utteranceBytes;
      if (remainingBytes < frame.pcm16.byteLength) {
        const takeSamples = Math.floor(Math.max(0, remainingBytes) / 2);
        if (takeSamples > 0) {
          this.chunks.push(new Int16Array(frame.pcm16.subarray(0, takeSamples)));
          this.utteranceBytes += takeSamples * 2;
          this.utteranceMs += (takeSamples / this.sampleRate) * 1000;
        }
        this.vad.reset();
        this.endUtterance(frame.timestampMs);
        return;
      }
      this.chunks.push(new Int16Array(frame.pcm16));
      this.utteranceBytes += frame.pcm16.byteLength;
      this.utteranceMs += frameMs;
      if (this.utteranceMs >= this.maxUtteranceMs || this.utteranceBytes >= this.maxUtteranceBytes) {
        this.vad.reset();
        this.endUtterance(frame.timestampMs);
        return;
      }
      if (
        !this.partialInFlight &&
        this.activeFinal === null &&
        this.pendingFinals.length === 0 &&
        this.utteranceMs - this.lastPartialAt >= this.partialIntervalMs
      ) {
        this.triggerPartial();
      }
      return;
    }
    this.pushPreRoll(frame.pcm16);
  }

  async flush(atMs = Date.now()): Promise<{ utteranceId: number; flushed: boolean }> {
    if (this.disposed) return { utteranceId: this.utteranceId, flushed: false };
    if (this.vad.state === "speech" && this.chunks.length > 0) {
      this.vad.reset();
      this.endUtterance(atMs);
    }
    if (this.activeFinal === null && this.pendingFinals.length === 0) {
      return { utteranceId: this.utteranceId, flushed: true };
    }
    await new Promise<void>((resolve) => {
      this.flushWaiters.push(resolve);
    });
    return { utteranceId: this.utteranceId, flushed: !this.disposed };
  }

  interrupt(reason = "user"): void {
    if (this.disposed) return;
    this.resetState();
    this.emitEvent({ type: "barge_in", utteranceId: this.utteranceId, reason });
  }
  dispose(): void {
    if (this.disposed) return;
    this.resetState();
    this.disposed = true;
    this.removeAllListeners();
  }

  private emitEvent(ev: VoiceStreamEvent): void { this.emit("event", ev); }
  private endUtterance(atMs: number): void {
    this.emitEvent({ type: "vad", state: "endpoint", atMs });
    if (!this.disposed) this.finalize();
  }
  private resolveFlushWaiters(): void {
    if (this.flushWaiters.length === 0) return;
    const waiters = this.flushWaiters.splice(0, this.flushWaiters.length);
    for (const resolve of waiters) resolve();
  }
  private pushPreRoll(pcm16: Int16Array): void {
    if (this.maxPreRollSamples <= 0) return;
    const copy = pcm16.length > this.maxPreRollSamples
      ? new Int16Array(pcm16.subarray(pcm16.length - this.maxPreRollSamples))
      : new Int16Array(pcm16);
    this.preRoll.push(copy);
    this.preRollSamples += copy.length;
    while (this.preRoll.length > 0 && this.preRollSamples > this.maxPreRollSamples) this.preRollSamples -= this.preRoll.shift()!.length;
  }
  private resetPartial(): void {
    this.partialCtrl.abort();
    this.partialGen += 1;
    this.partialCtrl = new AbortController();
    this.partialInFlight = false;
  }
  private resetState(): void {
    this.resetPartial();
    this.activeFinalCtrl?.abort();
    this.activeFinalCtrl = null;
    this.activeFinal = null;
    this.pendingFinals = [];
    this.chunks = [];
    this.preRoll = [];
    this.preRollSamples = this.utteranceBytes = this.utteranceMs = this.lastPartialAt = 0;
    this.vad.reset();
    this.resolveFlushWaiters();
  }

  private triggerPartial(): void {
    if (this.partialInFlight || this.activeFinal !== null || this.pendingFinals.length > 0) return;
    const pcm16 = concatPcm16(this.chunks);
    const { partialGen: gen, utteranceId } = this;
    const { signal } = this.partialCtrl;
    const seq = ++this.partialSeq;
    this.partialInFlight = true;
    this.lastPartialAt = this.utteranceMs;
    void safeCall(() => this.adapter.transcribePartial(pcm16, this.sampleRate, signal)).then(
      (text) => {
        if (gen === this.partialGen) this.partialInFlight = false;
        if (signal.aborted || gen !== this.partialGen || this.disposed || seq <= this.lastEmittedSeq || !text.trim()) return;
        this.lastEmittedSeq = seq;
        this.emitEvent({ type: "partial_transcript", text, seq, utteranceId });
      },
      (err: unknown) => {
        if (gen === this.partialGen) this.partialInFlight = false;
        if (signal.aborted || isAbortError(err) || gen !== this.partialGen || this.disposed) return;
        this.emitEvent({ type: "error", error: toError(err), stage: "partial" });
      },
    );
  }

  private finalize(): void {
    const pcm16 = concatPcm16(this.chunks);
    const { utteranceId } = this;
    this.chunks = [];
    this.utteranceBytes = this.utteranceMs = this.lastPartialAt = 0;
    this.resetPartial();
    if (pcm16.length === 0) return;
    const durationMs = (pcm16.length / this.sampleRate) * 1000;
    this.pendingFinals.push({ pcm16, utteranceId, durationMs });
    while (this.pendingFinals.length > MAX_PENDING_FINAL_TRANSCRIPTIONS) {
      this.pendingFinals.shift();
    }
    this.drainFinalQueue();
  }

  private drainFinalQueue(): void {
    if (this.disposed || this.activeFinal !== null) return;
    const next = this.pendingFinals.shift();
    if (!next) {
      this.resolveFlushWaiters();
      return;
    }
    const ctrl = new AbortController();
    this.activeFinalCtrl = ctrl;
    const p = safeCall(() => this.adapter.transcribeFinal(next.pcm16, this.sampleRate, ctrl.signal))
      .then(
        (text) => {
          if (ctrl.signal.aborted || this.disposed || !text.trim()) return;
          this.emitEvent({ type: "final_transcript", text, utteranceId: next.utteranceId, durationMs: next.durationMs });
        },
        (err: unknown) => {
          if (ctrl.signal.aborted || isAbortError(err) || this.disposed) return;
          this.emitEvent({ type: "error", error: toError(err), stage: "final" });
        },
      )
      .finally(() => {
        if (this.activeFinalCtrl === ctrl) {
          this.activeFinalCtrl = null;
        }
        if (this.activeFinal === p) {
          this.activeFinal = null;
        }
        this.drainFinalQueue();
      });
    this.activeFinal = p;
  }
}
