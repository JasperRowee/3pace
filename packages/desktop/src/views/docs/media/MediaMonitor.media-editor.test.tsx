// @vitest-environment happy-dom
/**
 * Track 8 · Astra rework #3 (preview while assets are still loading):
 *  - editing the timeline while a video probe / audio decode is in flight never leaves the asset stuck in a
 *    loading state (the late result of an outdated request is dropped, the asset is (re)loaded and shown);
 *  - starting playback before an audio buffer is decoded keeps the fallback <audio> element playing until the
 *    late buffer is scheduled on the CURRENT clock, then hands over (never silent, never doubled forever).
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
const render = (p: MediaProjectV2, playing = false, effMs = 0) =>
  act(() => root.render(<MediaMonitor project={p} effMs={effMs} playing={playing} onClock={() => {}} onEnded={() => {}} />));

describe("MediaMonitor · loading races", () => {
  it("a timeline edit during the video probe does not leave the asset stuck black: it is (re)loaded and shown", async () => {
    render(project("video"));
    expect(probes).toHaveLength(1);
    render(project("video", 500)); // edit while the probe is in flight
    for (const d of probes.splice(0)) d.resolve(null); // all outstanding probes settle (no MP4 index)
    await settle();
    render(project("video", 500));
    await settle();
    expect(host.querySelector("video")).not.toBeNull();
  });

  it("a timeline edit during the audio decode does not strand the asset in 'loading'", async () => {
    render(project("audio"));
    await settle();
    expect(decodes).toHaveLength(1);
    render(project("audio", 250));
    await settle();
    for (const d of decodes.splice(0)) d.resolve({ duration: 4 } as AudioBuffer);
    await settle();
    render(project("audio", 250));
    await settle();
    // the buffer is in place: playing schedules it on the context (no element fallback needed)
    render(project("audio", 250), true);
    await settle();
    expect(starts.length).toBeGreaterThan(0);
    expect(host.querySelector("audio")).toBeNull();
  });

  it("play before the decode finishes: the fallback element keeps playing, the late buffer is scheduled on the current clock, then the element hands over", async () => {
    const p = project("audio");
    render(p);
    await settle();
    render(p, true); // decode still pending
    await settle();
    const el = host.querySelector("audio");
    expect(el).not.toBeNull();
    const ctx = FakeAudioContext.last!;
    ctx.currentTime += 1.08; // ≈ 1 s of playback after the 80 ms lead
    act(() => flushRaf());
    expect(el!.paused).toBe(false); // sound comes from the element meanwhile
    expect(starts).toHaveLength(0);
    decodes[0]!.resolve({ duration: 4 } as AudioBuffer);
    await settle();
    // scheduled exactly where the clock will be when it starts (≈ 1.0 s + lead), not from 0
    expect(starts).toHaveLength(1);
    expect(starts[0]!.offset).toBeGreaterThan(1.0);
    expect(starts[0]!.offset).toBeLessThan(1.2);
    expect(Math.abs(starts[0]!.when - (ctx.currentTime + 0.08))).toBeLessThan(0.001);
    // until the buffer actually starts, the element stays mounted and playing
    expect(host.querySelector("audio")).not.toBeNull();
    expect(host.querySelector("audio")!.paused).toBe(false);
    ctx.currentTime += 0.1;
    act(() => flushRaf());
    await settle();
    expect(host.querySelector("audio")).toBeNull();
  });
});
