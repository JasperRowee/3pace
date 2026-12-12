import { EventEmitter } from "node:events";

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

export class VoiceStreamSession extends EventEmitter {
  private readonly adapter: VoiceTranscriberAdapter;
  private readonly sampleRate: number;
  private readonly partialIntervalMs: number;
  private readonly maxPreRollSamples: number;
  private readonly maxUtteranceMs: number;
  private readonly vad: EnergyVadDetector;
  private readonly finalCtrls = new Map<number, AbortController>();
  private preRoll: Int16Array[] = [];
  private chunks: Int16Array[] = [];
  private preRollSamples = 0;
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
    this.adapter = options.adapter;
    this.sampleRate = options.sampleRate ?? 16000;
    this.partialIntervalMs = options.partialIntervalMs ?? 300;
    this.maxPreRollSamples = Math.max(0, Math.floor(((options.preRollMs ?? 200) / 1000) * this.sampleRate));
    this.maxUtteranceMs = options.maxUtteranceMs ?? 30000;
    this.vad = new EnergyVadDetector(options);
  }

  pushFrame(frame: AudioFrame): void {
    if (this.disposed || frame.pcm16.length === 0) return;
    if (frame.sampleRate !== this.sampleRate) {
      this.emitEvent({ type: "error", error: new Error(`Sample rate mismatch: expected ${this.sampleRate}, got ${frame.sampleRate}`), stage: "frame" });
      return;
    }
    const frameMs = (frame.pcm16.length / this.sampleRate) * 1000;
    const transition = this.vad.push(computeFrameRms(frame.pcm16), frameMs);
    if (transition === "speech") {
      this.utteranceId += 1;
      this.chunks = this.preRoll;
      this.preRoll = [];
      this.preRollSamples = this.utteranceMs = this.lastPartialAt = 0;
      this.emitEvent({ type: "vad", state: "speech", atMs: frame.timestampMs });
      if (this.disposed) return;
    } else if (transition === "endpoint") { this.endUtterance(frame.timestampMs); return; }
    if (this.vad.state === "speech") {
      this.chunks.push(new Int16Array(frame.pcm16));
      this.utteranceMs += frameMs;
      if (this.utteranceMs >= this.maxUtteranceMs) { this.vad.reset(); this.endUtterance(frame.timestampMs); return; }
      if (!this.partialInFlight && this.utteranceMs - this.lastPartialAt >= this.partialIntervalMs) this.triggerPartial();
      return;
    }
    this.pushPreRoll(frame.pcm16);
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
  private pushPreRoll(pcm16: Int16Array): void {
    if (this.maxPreRollSamples <= 0) return;
    this.preRoll.push(new Int16Array(pcm16));
    this.preRollSamples += pcm16.length;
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
    for (const ctrl of this.finalCtrls.values()) ctrl.abort();
    this.finalCtrls.clear();
    this.chunks = [];
    this.preRoll = [];
    this.preRollSamples = this.utteranceMs = this.lastPartialAt = 0;
    this.vad.reset();
  }

  private triggerPartial(): void {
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
    this.utteranceMs = this.lastPartialAt = 0;
    this.resetPartial();
    if (pcm16.length === 0) return;
    const durationMs = (pcm16.length / this.sampleRate) * 1000;
    const ctrl = new AbortController();
    this.finalCtrls.set(utteranceId, ctrl);
    void safeCall(() => this.adapter.transcribeFinal(pcm16, this.sampleRate, ctrl.signal)).then(
      (text) => {
        this.finalCtrls.delete(utteranceId);
        if (ctrl.signal.aborted || this.disposed || !text.trim()) return;
        this.emitEvent({ type: "final_transcript", text, utteranceId, durationMs });
      },
      (err: unknown) => {
        this.finalCtrls.delete(utteranceId);
        if (ctrl.signal.aborted || isAbortError(err) || this.disposed) return;
        this.emitEvent({ type: "error", error: toError(err), stage: "final" });
      },
    );
  }
}
