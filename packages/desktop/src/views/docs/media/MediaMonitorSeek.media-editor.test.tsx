// @vitest-environment happy-dom
/**
 * Track 8 · Astra REJECT round 2 · #5: seeking WHILE PLAYING (mouse scrub / keyboard frame step) restarts the audio
 * master clock and reschedules sound from the target; the clock never reports the old position afterwards.
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { createDefaultMediaProject, type MediaProjectV2 } from "@3pace/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const probes: Array<ReturnType<typeof deferred<unknown>>> = [];
vi.mock("./decode/webcodecsSource.ts", () => ({
  webCodecsSupported: () => true,
  browserWebCodecsDeps: () => ({}),
  WebCodecsVideoSource: class {},
}));
vi.mock("./decode/mp4Index.ts", () => ({
  httpRangeSource: () => {
    const d = deferred<unknown>();
    probes.push(d);
    return d.promise;
  },
  readMp4VideoIndex: async () => null, // not an MP4 we can index → element fallback
}));

/** Fake AudioContext: a controllable sample clock, recorded buffer starts, decodes resolved by the test. */
const decodes: Array<ReturnType<typeof deferred<AudioBuffer>>> = [];
const starts: Array<{ when: number; offset: number; duration: number }> = [];
class FakeAudioContext {
  static last: FakeAudioContext | null = null;
  currentTime = 10;
  destination = {};
  constructor() {
    FakeAudioContext.last = this;
  }
  resume() {
    return Promise.resolve();
  }
  close() {
    return Promise.resolve();
  }
  decodeAudioData() {
    const d = deferred<AudioBuffer>();
    decodes.push(d);
    return d.promise;
  }
  createGain() {
    return { gain: { value: 1 }, connect: () => ({}) };
  }
  createBufferSource() {
    return {
      buffer: null,
      connect: (g: unknown) => g,
      start: (when: number, offset: number, duration: number) => starts.push({ when, offset, duration }),
      stop: () => {},
      disconnect: () => {},
    };
  }
}

let rafQueue: FrameRequestCallback[] = [];
const flushRaf = () => {
  const q = rafQueue;
  rafQueue = [];
  for (const cb of q) cb(0);
};

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  probes.length = 0;
  decodes.length = 0;
  starts.length = 0;
  rafQueue = [];
  (window as unknown as { AudioContext: unknown }).AudioContext = FakeAudioContext;
  window.requestAnimationFrame = (cb) => {
    rafQueue.push(cb);
    return rafQueue.length;
  };
  window.cancelAnimationFrame = () => {};
  vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, arrayBuffer: async () => new ArrayBuffer(8) })));
  HTMLMediaElement.prototype.play = function play() {
    Object.defineProperty(this, "paused", { value: false, configurable: true });
    return Promise.resolve();
  };
  HTMLMediaElement.prototype.pause = function pause() {
    Object.defineProperty(this, "paused", { value: true, configurable: true });
  };
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const { MediaMonitor } = await import("./MediaMonitor");

function project(kind: "video" | "audio", startMs = 0): MediaProjectV2 {
  const p = createDefaultMediaProject("预览");
  p.timeline.assets.push(
    kind === "video"
      ? { id: "ast_v", kind: "video", src: "/api/attachments/att_v/v.webm", name: "v.webm", durationMs: 4000, hasAudio: false, hasVideo: true }
      : { id: "ast_a", kind: "audio", src: "/api/attachments/att_a/a.wav", name: "a.wav", durationMs: 4000, hasAudio: true, hasVideo: false },
  );
  p.timeline.clips.push({ id: "clp_1", trackId: kind === "video" ? "trk_v1" : "trk_a1", assetId: kind === "video" ? "ast_v" : "ast_a", startMs, inMs: 0, outMs: 4000, gainDb: 0 });
  return p;
}

const settle = async () => {
  for (let i = 0; i < 5; i++) await act(async () => await Promise.resolve());
};
const clockCalls: Array<{ ms: number; seq: number | undefined }> = [];
const show = (p: MediaProjectV2, playing: boolean, effMs: number, seekSeq: number) =>
  act(() =>
    root.render(<MediaMonitor project={p} effMs={effMs} playing={playing} seekSeq={seekSeq} onClock={(ms: number, seq?: number) => clockCalls.push({ ms, seq })} onEnded={() => {}} />),
  );

async function playingAt920(p: MediaProjectV2) {
  clockCalls.length = 0;
  show(p, false, 0, 0);
  await settle();
  decodes[0]!.resolve({ duration: 4 } as AudioBuffer);
  await settle();
  show(p, true, 0, 0);
  await settle();
  const ctx = FakeAudioContext.last!;
  ctx.currentTime += 0.08 + 0.92; // 920 ms of playback after the lead
  act(() => flushRaf());
  const last = clockCalls.at(-1)!;
  expect(last.ms).toBeGreaterThan(900);
  expect(last.ms).toBeLessThan(940);
  return ctx;
}

describe("MediaMonitor · seek while playing", () => {
  it("a mouse seek to 3000 ms restarts the clock there: the next frame reports ≈3000, sound rescheduled from 3.0 s", async () => {
    const p = project("audio");
    const ctx = await playingAt920(p);
    const startsBefore = starts.length;
    show(p, true, 3000, 1);
    await settle();
    // sound restarted from the target on the current clock
    const fresh = starts.slice(startsBefore);
    expect(fresh).toHaveLength(1);
    expect(fresh[0]!.offset).toBeCloseTo(3.0, 2);
    expect(Math.abs(fresh[0]!.when - (ctx.currentTime + 0.08))).toBeLessThan(0.001);
    ctx.currentTime += 0.08 + 0.016;
    act(() => flushRaf());
    const after = clockCalls.at(-1)!;
    expect(after.ms).toBeGreaterThanOrEqual(3000);
    expect(after.ms).toBeLessThan(3050);
    // every report after the seek is tagged with the new seek generation
    expect(after.seq).toBe(1);
  });

  it("a keyboard frame step (+1 frame) while playing also restarts from the stepped position", async () => {
    const p = project("audio");
    const ctx = await playingAt920(p);
    const stepped = clockCalls.at(-1)!.ms + 1000 / 30;
    show(p, true, stepped, 1);
    await settle();
    ctx.currentTime += 0.08;
    act(() => flushRaf());
    expect(Math.abs(clockCalls.at(-1)!.ms - stepped)).toBeLessThan(2);
  });

  it("without a new seek generation a re-render keeps the running clock (no restart on every effMs tick)", async () => {
    const p = project("audio");
    const ctx = await playingAt920(p);
    const startsBefore = starts.length;
    show(p, true, clockCalls.at(-1)!.ms, 0);
    await settle();
    expect(starts.length).toBe(startsBefore);
    ctx.currentTime += 0.1;
    act(() => flushRaf());
    expect(clockCalls.at(-1)!.ms).toBeGreaterThan(1000);
  });
});
