import { describe, expect, it } from "vitest";
import {
  EnergyVadDetector,
  VoiceStreamSession,
  computeFrameRms,
  type VoiceStreamEvent,
  type VoiceTranscriberAdapter,
} from "../runtime/voice-stream";

const frame = (amp: number, ts: number) => ({
  pcm16: new Int16Array(320).fill(amp),
  sampleRate: 16000,
  timestampMs: ts,
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const flush = () => new Promise<void>((r) => setImmediate(r));

describe("computeFrameRms", () => {
  it("returns 0 for empty and all-zero inputs", () => {
    expect(computeFrameRms(new Int16Array(0))).toBe(0);
    expect(computeFrameRms(new Int16Array(320))).toBe(0);
  });

  it("returns 0.5 for constant 16384", () => {
    expect(computeFrameRms(new Int16Array(320).fill(16384))).toBe(0.5);
  });

  it("returns close to 1 for alternating +/-32767", () => {
    const pcm = new Int16Array(320);
    for (let i = 0; i < pcm.length; i++) pcm[i] = i % 2 === 0 ? 32767 : -32767;
    expect(computeFrameRms(pcm)).toBeCloseTo(1, 3);
  });
});

describe("EnergyVadDetector", () => {
  it("transitions silence -> speech -> endpoint -> silence with hysteresis and frameMs guard", () => {
    const vad = new EnergyVadDetector();

    // frameMs <= 0 never advances state
    for (let i = 0; i < 10; i++) {
      expect(vad.push(0.5, 0)).toBeNull();
      expect(vad.push(0.5, -20)).toBeNull();
    }
    expect(vad.state).toBe("silence");

    // 5 loud frames -> null, 6th -> speech
    for (let i = 0; i < 5; i++) expect(vad.push(0.05, 20)).toBeNull();
    expect(vad.push(0.05, 20)).toBe("speech");

    // 29 silent frames -> null, 30th -> endpoint
    for (let i = 0; i < 29; i++) expect(vad.push(0.001, 20)).toBeNull();
    expect(vad.push(0.001, 20)).toBe("endpoint");

    // Next push resets to silence
    expect(vad.push(0.001, 20)).toBeNull();
    expect(vad.state).toBe("silence");
  });

  it("does not reset the speech accumulator on a dip between release level and threshold", () => {
    const vad = new EnergyVadDetector();

    for (let i = 0; i < 3; i++) expect(vad.push(0.05, 20)).toBeNull();
    // 0.015 is between releaseThreshold (0.012) and speechThreshold (0.02)
    expect(vad.push(0.015, 20)).toBeNull();
    for (let i = 0; i < 2; i++) expect(vad.push(0.05, 20)).toBeNull();
    expect(vad.push(0.05, 20)).toBe("speech");
  });
});

describe("VoiceStreamSession streaming", () => {
  it("emits speech, partial_transcript, endpoint, and final_transcript in sequence", async () => {
    const calls: string[] = [];
    const adapter: VoiceTranscriberAdapter = {
      async transcribePartial() {
        calls.push("partial");
        return "hello";
      },
      async transcribeFinal() {
        calls.push("final");
        return "hello world";
      },
    };

    const session = new VoiceStreamSession({
      adapter,
      minSpeechMs: 40,
      silenceEndpointMs: 100,
      partialIntervalMs: 40,
    });
    const events: VoiceStreamEvent[] = [];
    session.on("event", (ev: VoiceStreamEvent) => events.push(ev));

    let ts = 0;
    for (let i = 0; i < 4; i++) {
      session.pushFrame(frame(10000, ts));
      ts += 20;
    }
    await flush();

    for (let i = 0; i < 5; i++) {
      session.pushFrame(frame(0, ts));
      ts += 20;
    }
    await flush();

    expect(calls).toContain("partial");
    expect(calls).toContain("final");

    const speechIdx = events.findIndex((e) => e.type === "vad" && e.state === "speech");
    const partialIdx = events.findIndex((e) => e.type === "partial_transcript" && e.utteranceId === 1);
    const endpointIdx = events.findIndex((e) => e.type === "vad" && e.state === "endpoint");
    const finalIdx = events.findIndex(
      (e) => e.type === "final_transcript" && e.utteranceId === 1 && e.text === "hello world",
    );

    expect(speechIdx).toBeGreaterThanOrEqual(0);
    expect(partialIdx).toBeGreaterThan(speechIdx);
    expect(endpointIdx).toBeGreaterThan(partialIdx);
    expect(finalIdx).toBeGreaterThan(endpointIdx);
  });

  it("emits a frame error event on sample rate mismatch", () => {
    const adapter: VoiceTranscriberAdapter = {
      transcribePartial: async () => "",
      transcribeFinal: async () => "",
    };
    const session = new VoiceStreamSession({ adapter, sampleRate: 16000 });
    const events: VoiceStreamEvent[] = [];
    session.on("event", (ev: VoiceStreamEvent) => events.push(ev));

    session.pushFrame({ pcm16: new Int16Array(320).fill(5000), sampleRate: 8000, timestampMs: 0 });

    expect(events).toHaveLength(1);
    expect(events[0]?.type).toBe("error");
    if (events[0]?.type === "error") {
      expect(events[0].stage).toBe("frame");
    }
  });
});

describe("VoiceStreamSession barge-in and dispose", () => {
  it("aborts in-flight partial and final transcriptions on interrupt, suppresses stale results, and resumes cleanly", async () => {
    const partialDefs: Array<ReturnType<typeof deferred<string>>> = [];
    const finalDefs: Array<ReturnType<typeof deferred<string>>> = [];
    const signals: AbortSignal[] = [];

    const adapter: VoiceTranscriberAdapter = {
      transcribePartial(_pcm, _sr, signal) {
        signals.push(signal);
        const d = deferred<string>();
        partialDefs.push(d);
        return d.promise;
      },
      transcribeFinal(_pcm, _sr, signal) {
        signals.push(signal);
        const d = deferred<string>();
        finalDefs.push(d);
        return d.promise;
      },
    };

    const session = new VoiceStreamSession({
      adapter,
      minSpeechMs: 40,
      silenceEndpointMs: 100,
      partialIntervalMs: 40,
    });
    const events: VoiceStreamEvent[] = [];
    session.on("event", (ev: VoiceStreamEvent) => events.push(ev));

    // 1. Start speech and reach endpoint so both partial and final are pending.
    let ts = 0;
    for (let i = 0; i < 3; i++) {
      session.pushFrame(frame(10000, ts));
      ts += 20;
    }
    for (let i = 0; i < 5; i++) {
      session.pushFrame(frame(0, ts));
      ts += 20;
    }
    expect(partialDefs).toHaveLength(1);
    expect(finalDefs).toHaveLength(1);

    // 2. Interrupt synchronously emits barge_in and aborts captured signals.
    session.interrupt("user");
    const bargeInIdx = events.findIndex(
      (e) => e.type === "barge_in" && e.utteranceId === 1 && e.reason === "user",
    );
    expect(bargeInIdx).toBe(events.length - 1);
    expect(signals.every((s) => s.aborted)).toBe(true);

    // 3. Resolve stale deferreds -> no transcripts emitted after barge_in.
    partialDefs[0]!.resolve("stale text");
    finalDefs[0]!.resolve("stale text");
    await flush();

    const afterBargeIn = events.slice(bargeInIdx + 1);
    expect(afterBargeIn.some((e) => e.type === "partial_transcript" || e.type === "final_transcript")).toBe(false);

    // 4. Follow-up utterance gets utteranceId 2 and emits normally.
    for (let i = 0; i < 3; i++) {
      session.pushFrame(frame(10000, ts));
      ts += 20;
    }
    partialDefs[1]!.resolve("second partial");
    await flush();

    for (let i = 0; i < 5; i++) {
      session.pushFrame(frame(0, ts));
      ts += 20;
    }
    finalDefs[1]!.resolve("second final");
    await flush();

    expect(
      events.some((e) => e.type === "partial_transcript" && e.utteranceId === 2 && e.text === "second partial"),
    ).toBe(true);
    expect(
      events.some((e) => e.type === "final_transcript" && e.utteranceId === 2 && e.text === "second final"),
    ).toBe(true);

    // 5. dispose() then late resolves -> zero new events.
    for (let i = 0; i < 3; i++) {
      session.pushFrame(frame(10000, ts));
      ts += 20;
    }
    for (let i = 0; i < 5; i++) {
      session.pushFrame(frame(0, ts));
      ts += 20;
    }
    session.dispose();
    const countAfterDispose = events.length;

    partialDefs[2]!.resolve("after dispose");
    finalDefs[2]!.resolve("after dispose");
    await flush();

    expect(events).toHaveLength(countAfterDispose);
  });
});
