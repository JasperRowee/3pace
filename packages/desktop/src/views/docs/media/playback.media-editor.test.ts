import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { applyMediaOps, computeEdl, createDefaultMediaProject, type MediaProjectV2 } from "@3pace/shared";
import { describe, expect, it, vi } from "vitest";
import { audioContextTime, driftCorrection, DRIFT_TOLERANCE_MS, PlaybackClock } from "./playback/clock.ts";
import { planAudioPlayback } from "./playback/audioPlan.ts";
import { bytesSource, readMp4VideoIndex } from "./decode/mp4Index.ts";
import { FrameCache } from "./decode/frameCache.ts";
import { WebCodecsVideoSource, type DecoderLike } from "./decode/webcodecsSource.ts";

/**
 * Track 8 · Astra rework (desktop playback): the AudioContext is the ONE master clock (no performance.now), media
 * elements are corrected beyond 40 ms, audio is scheduled on the context from the shared EDL, and video frames are
 * decoded with WebCodecs from our own MP4 index (bounded VideoFrame cache, every evicted frame closed).
 */

describe("master clock", () => {
  it("is driven only by the AudioContext time source", () => {
    const ctx = { currentTime: 10 };
    const clock = new PlaybackClock(audioContextTime(ctx));
    clock.start(2000, 10.05); // scheduled lead: starts when the context reaches 10.05 s
    expect(clock.timeMs()).toBe(2000);
    ctx.currentTime = 11.05;
    expect(clock.timeMs()).toBeCloseTo(3000, 6);
    expect(clock.pause()).toBeCloseTo(3000, 6);
    ctx.currentTime = 20;
    expect(clock.timeMs()).toBeCloseTo(3000, 6);
    clock.seek(500);
    expect(clock.timeMs()).toBe(500);
    expect(clock.playing).toBe(false);
  });

  it("drift tolerance is 40 ms: within it nothing is touched, beyond it the element seeks to the clock", () => {
    expect(DRIFT_TOLERANCE_MS).toBe(40);
    expect(driftCorrection(1.03, 1000)).toBeNull();
    expect(driftCorrection(0.959, 1000)).toBeCloseTo(1.0, 6);
    expect(driftCorrection(1.05, 1000)).toBeCloseTo(1.0, 6);
  });
});

describe("audio scheduling from the shared EDL", () => {
  function proj(): MediaProjectV2 {
    const r = applyMediaOps(
      createDefaultMediaProject("a"),
      [
        { op: "add_asset", asset: { id: "ast_v", kind: "video", src: "/api/attachments/att_v/v.mp4", name: "v", durationMs: 10_000, hasAudio: true, hasVideo: true } },
        { op: "add_asset", asset: { id: "ast_m", kind: "audio", src: "/api/attachments/att_m/m.wav", name: "m", durationMs: 8000, hasAudio: true, hasVideo: false } },
        { op: "insert_clip", clip: { id: "clp_v", trackId: "trk_v1", assetId: "ast_v", startMs: 0, inMs: 0, outMs: 6000 } },
        { op: "insert_clip", clip: { id: "clp_m", trackId: "trk_a1", assetId: "ast_m", startMs: 1000, inMs: 500, outMs: 4500 } },
        { op: "set_clip_props", clipId: "clp_m", gainDb: -6 },
        { op: "cut_ranges", assetId: "ast_v", ranges: [{ startMs: 2000, endMs: 3000 }], reason: "manual" },
      ],
      { trusted: true },
    );
    if (!r.ok) throw new Error(r.reason);
    return r.project;
  }

  it("every audible segment from the playhead on, at context time, with source offset and gain", () => {
    const items = planAudioPlayback(computeEdl(proj()), () => true, 1500, 100);
    // video track after the cut: [0,2000) src 0-2000 and [2000,5000) src 3000-6000
    expect(items.map((i) => [i.assetId, +i.whenSec.toFixed(3), +i.offsetSec.toFixed(3), +i.durationSec.toFixed(3)])).toEqual([
      ["ast_v", 100, 1.5, 0.5],
      ["ast_v", 100.5, 3, 3],
      ["ast_m", 100, 1, 3.5],
    ]);
    expect(items.find((i) => i.assetId === "ast_m")!.gain).toBeCloseTo(Math.pow(10, -6 / 20), 6);
  });

  it("muted tracks and assets without sound are not scheduled", () => {
    const p = proj();
    p.timeline.tracks.find((t) => t.id === "trk_a1")!.muted = true;
    expect(planAudioPlayback(computeEdl(p), (id) => id !== "ast_v", 0, 0)).toEqual([]);
  });
});

/* ---------------- a minimal ISO BMFF writer for deterministic fixtures ---------------- */

const u32 = (n: number) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
const u16 = (n: number) => [(n >>> 8) & 255, n & 255];
const ascii = (s: string) => [...s].map((c) => c.charCodeAt(0));
function box(type: string, ...parts: number[][]): number[] {
  const body = parts.flat();
  return [...u32(body.length + 8), ...ascii(type), ...body];
}
const full = (v = 0) => [v, 0, 0, 0];

/** 10 frames at 25 fps (timescale 12800, delta 512), keys at #1 and #6, a ctts offset, 2 chunks of 5. */
function syntheticMp4(): { bytes: Uint8Array; sizes: number[] } {
  const sizes = [40, 11, 12, 13, 14, 41, 15, 16, 17, 18];
  const avcC = box("avcC", [1, 0x64, 0x00, 0x1f, 0xff, 0xe1, ...u16(4), 0x67, 0x64, 0x00, 0x1f, 1, ...u16(4), 0x68, 0xee, 0x3c, 0x80]);
  const avc1 = box("avc1", [0, 0, 0, 0, 0, 0, ...u16(1)], [...u16(0), ...u16(0), ...Array(12).fill(0), ...u16(320), ...u16(240), ...u32(0x00480000), ...u32(0x00480000), ...u32(0), ...u16(1), ...Array(32).fill(0), ...u16(0x18), 0xff, 0xff], avcC);
  const stsd = box("stsd", full(), u32(1), avc1);
  const stts = box("stts", full(), u32(1), u32(10), u32(512));
  const ctts = box("ctts", full(), u32(1), u32(10), u32(512));
  const stss = box("stss", full(), u32(2), u32(1), u32(6));
  const stsz = box("stsz", full(), u32(0), u32(10), sizes.flatMap(u32));
  const stsc = box("stsc", full(), u32(1), u32(1), u32(5), u32(1));
  const build = (chunk1: number, chunk2: number) => {
    const stco = box("stco", full(), u32(2), u32(chunk1), u32(chunk2));
    const stbl = box("stbl", stsd, stts, ctts, stss, stsz, stsc, stco);
    const minf = box("minf", box("vmhd", full(), u16(0), u16(0), u16(0), u16(0)), stbl);
    const mdhd = box("mdhd", full(), u32(0), u32(0), u32(12800), u32(5120), u16(0x55c4), u16(0));
    const hdlr = box("hdlr", full(), u32(0), ascii("vide"), u32(0), u32(0), u32(0), [...ascii("V"), 0]);
    const sound = box("trak", box("mdia", box("mdhd", full(), u32(0), u32(0), u32(48000), u32(0), u16(0), u16(0)), box("hdlr", full(), u32(0), ascii("soun"), u32(0), u32(0), u32(0), [0])));
    return box("moov", box("mvhd", full(), Array(96).fill(0)), sound, box("trak", box("tkhd", full(), Array(80).fill(0)), box("mdia", mdhd, hdlr, minf)));
  };
  const ftyp = box("ftyp", ascii("isom"), u32(512), ascii("isomavc1"));
  const payload = sizes.flatMap((n, i) => Array(n).fill(i));
  const moovLen = build(0, 0).length;
  const mdatStart = ftyp.length + moovLen + 8;
  const second = mdatStart + sizes.slice(0, 5).reduce((a, b) => a + b, 0);
  const bytes = new Uint8Array([...ftyp, ...build(mdatStart, second), ...box("mdat", payload)]);
  return { bytes, sizes };
}

describe("MP4 index (our own demuxer: no new dependency)", () => {
  it("finds the video track behind a sound track and builds the sample table", async () => {
    const { bytes, sizes } = syntheticMp4();
    const idx = (await readMp4VideoIndex(bytesSource(bytes)))!;
    expect(idx.codec).toBe("avc1.64001f");
    expect([idx.codedWidth, idx.codedHeight]).toEqual([320, 240]);
    expect(idx.description[0]).toBe(1);
    expect(idx.samples).toHaveLength(10);
    expect(idx.samples.map((s) => s.size)).toEqual(sizes);
    expect(idx.samples.filter((s) => s.key).map((s) => idx.samples.indexOf(s))).toEqual([0, 5]);
    expect(idx.samples[1]!.dtsUs).toBe(40_000);
    // composition offset (ctts) is applied: presentation = decode + 40 ms
    expect(idx.samples[0]!.ctsUs).toBe(40_000);
    expect(idx.samples[1]!.ctsUs).toBe(80_000);
    // each sample's bytes are exactly its payload
    for (let i = 0; i < 10; i += 1) {
      const s = idx.samples[i]!;
      expect([...bytes.slice(s.offset, s.offset + s.size)].every((b) => b === i)).toBe(true);
    }
    expect(idx.durationUs).toBe(400_000);
  });

  it("returns null for non-MP4 bytes and truncated boxes without throwing", async () => {
    expect(await readMp4VideoIndex(bytesSource(new TextEncoder().encode("not a movie at all")))).toBeNull();
    const { bytes } = syntheticMp4();
    expect(await readMp4VideoIndex(bytesSource(bytes.slice(0, 60)))).toBeNull();
  });

  const FF = ["/opt/homebrew/bin/ffmpeg", "/usr/local/bin/ffmpeg"].find((p) => fs.existsSync(p));
  it.skipIf(!FF)("parses a real ffmpeg H.264 MP4 (with B-frames and audio)", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tp-mp4idx-"));
    try {
      const file = path.join(dir, "real.mp4");
      execFileSync(FF!, ["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "testsrc=size=320x240:rate=25:duration=2", "-f", "lavfi", "-i", "sine=duration=2", "-shortest", "-c:v", "libx264", "-g", "25", "-bf", "2", "-pix_fmt", "yuv420p", "-c:a", "aac", file]);
      const idx = (await readMp4VideoIndex(bytesSource(new Uint8Array(fs.readFileSync(file)))))!;
      expect(idx.codec).toMatch(/^avc1\.[0-9a-f]{6}$/);
      expect(idx.samples.length).toBe(50);
      expect(idx.samples[0]!.key).toBe(true);
      expect(idx.samples.filter((s) => s.key).length).toBe(2);
      expect(Math.abs(idx.durationUs - 2_000_000)).toBeLessThanOrEqual(40_000);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("VideoFrame cache", () => {
  it("keeps at most N frames and closes every evicted / cleared frame", () => {
    const frames = Array.from({ length: 6 }, (_, i) => ({ timestamp: i * 40_000, close: vi.fn() }));
    const cache = new FrameCache<(typeof frames)[number]>(4);
    for (const f of frames) cache.put(f);
    expect(cache.size).toBe(4);
    expect(frames[0]!.close).toHaveBeenCalledTimes(1);
    expect(frames[1]!.close).toHaveBeenCalledTimes(1);
    expect(cache.bestAtOrBefore(150_000)?.timestamp).toBe(120_000);
    expect(cache.get(40_000)).toBeUndefined();
    cache.get(80_000); // touch → most recent
    cache.put({ timestamp: 999, close: vi.fn() });
    expect(frames[3]!.close).toHaveBeenCalledTimes(1);
    expect(frames[2]!.close).not.toHaveBeenCalled();
    cache.clear();
    expect(frames.slice(2).every((f) => f.close.mock.calls.length === 1)).toBe(true);
    // a duplicate timestamp replaces (and closes) the older frame
    const a = { timestamp: 1, close: vi.fn() };
    cache.put(a);
    cache.put({ timestamp: 1, close: vi.fn() });
    expect(a.close).toHaveBeenCalledTimes(1);
  });
  it("defaults to 60 frames", () => {
    const cache = new FrameCache<{ timestamp: number; close: () => void }>();
    for (let i = 0; i < 100; i += 1) cache.put({ timestamp: i, close: () => {} });
    expect(cache.size).toBe(60);
  });
});

describe("WebCodecs frame source (decoder injected)", () => {
  function fakeDecoder() {
    const log: Array<{ kind: string; ts?: number; key?: boolean }> = [];
    let output: (f: { timestamp: number; close: () => void }) => void = () => {};
    const created: DecoderLike[] = [];
    const make = (out: typeof output): DecoderLike => {
      output = out;
      const d: DecoderLike = {
        configure: (cfg) => log.push({ kind: `configure:${(cfg as { codec: string }).codec}` }),
        decode: (chunk) => {
          const c = chunk as { timestamp: number; type: string };
          log.push({ kind: "decode", ts: c.timestamp, key: c.type === "key" });
          queueMicrotask(() => output({ timestamp: c.timestamp, close: vi.fn() }));
        },
        flush: async () => {
          log.push({ kind: "flush" });
        },
        reset: () => log.push({ kind: "reset" }),
        close: () => log.push({ kind: "close" }),
      };
      created.push(d);
      return d;
    };
    return { log, make, created };
  }

  it("seeks from the preceding key frame, continues forward without a reset, resets to seek back", async () => {
    const { bytes } = syntheticMp4();
    const src = bytesSource(bytes);
    const idx = (await readMp4VideoIndex(src))!;
    const dec = fakeDecoder();
    const source = new WebCodecsVideoSource(idx, src, { createDecoder: (out) => dec.make(out), makeChunk: (init) => init });
    const f7 = await source.frameAt(idx.samples[7]!.ctsUs / 1000);
    expect(f7?.timestamp).toBe(idx.samples[7]!.ctsUs);
    const decodes = dec.log.filter((l) => l.kind === "decode");
    expect(decodes[0]).toMatchObject({ ts: idx.samples[5]!.ctsUs, key: true });
    expect(dec.log[0]!.kind).toBe("configure:avc1.64001f");
    const resetsBefore = dec.log.filter((l) => l.kind === "reset" || l.kind.startsWith("configure")).length;
    const f8 = await source.frameAt(idx.samples[8]!.ctsUs / 1000);
    expect(f8?.timestamp).toBe(idx.samples[8]!.ctsUs);
    expect(dec.log.filter((l) => l.kind === "reset" || l.kind.startsWith("configure")).length).toBe(resetsBefore);
    await source.frameAt(idx.samples[2]!.ctsUs / 1000);
    const afterBack = dec.log.slice(dec.log.findIndex((l, i) => i > 0 && l.kind === "reset"));
    expect(afterBack.find((l) => l.kind === "decode")).toMatchObject({ ts: idx.samples[0]!.ctsUs, key: true });
    source.close();
    expect(dec.log.at(-1)!.kind).toBe("close");
  });
});

describe("PreloadRegistry (loads outlive effect runs; no stranded 'loading')", async () => {
  const { PreloadRegistry } = await import("./playback/preload.ts");
  const flush = () => new Promise((r) => setTimeout(r, 0));

  it("an aborted (no longer needed) load is forgotten and its late result dropped + disposed; a new need reloads", async () => {
    const reg = new PreloadRegistry<{ id: number }>();
    const disposed: number[] = [];
    let release!: (v: { id: number }) => void;
    reg.begin("a", () => new Promise((r) => (release = r)), () => {}, (v) => disposed.push(v.id));
    reg.retain(new Set()); // the asset left the timeline mid-load
    expect(reg.get("a")).toBeUndefined();
    release({ id: 1 });
    await flush();
    expect(reg.get("a")).toBeUndefined();
    expect(disposed).toEqual([1]);
    const settled: unknown[] = [];
    reg.begin("a", async () => ({ id: 2 }), (_, v) => settled.push(v));
    await flush();
    expect(reg.ready("a")).toEqual({ id: 2 });
    expect(settled).toEqual([{ id: 2 }]);
  });

  it("a still-needed load survives retain; failures and null results become the fallback", async () => {
    const reg = new PreloadRegistry<number>();
    reg.begin("keep", async () => 7, () => {});
    reg.retain(new Set(["keep"]));
    reg.begin("bad", async () => Promise.reject(new Error("decode")), () => {});
    reg.begin("none", async () => null, () => {});
    await flush();
    expect(reg.ready("keep")).toBe(7);
    expect(reg.get("bad")).toEqual({ status: "fallback" });
    expect(reg.get("none")).toEqual({ status: "fallback" });
    expect(reg.clear()).toEqual([7]);
  });
});
