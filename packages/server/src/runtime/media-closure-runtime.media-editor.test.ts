import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildTranscribeEngine, computePeaks, mediaCacheDir, readCachedPeaks, resolveFfmpegBinary } from "./media-director.ts";

/**
 * Track 8 · 6.2 Astra closure, runtime half:
 *   #3 the waveform cache root is bound to the REAL dataDir; a symlinked cache root or a symlinked cache file is
 *      never read from nor written through, and cache files are published atomically.
 *   #5 the production transcription path runs faster-whisper with word timestamps and parses its word JSON
 *      (`parseFasterWhisperJson`); only when no word timestamps come back does it degrade to segment precision.
 */
const FFMPEG = resolveFfmpegBinary();

let root: string;
let dataDir: string;
let attDir: string;
let outside: string;
beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "3pace-media-close-")));
  dataDir = path.join(root, "data");
  attDir = path.join(dataDir, "attachments");
  outside = path.join(root, "outside");
  fs.mkdirSync(attDir, { recursive: true });
  fs.mkdirSync(outside, { recursive: true });
});
afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

/** same key the cache uses: (real path, size, mtime, pps) */
function cacheName(input: string, pps: number): string {
  const real = fs.realpathSync(input);
  const st = fs.statSync(real);
  return `${crypto.createHash("sha256").update(`${real}\0${st.size}\0${st.mtimeMs}\0${pps}`).digest("hex").slice(0, 32)}.peaks.json`;
}
const FORGED = JSON.stringify({ peaksPerSecond: 100, values: [0.999, 0.999, 0.999] });
const listOutside = () => fs.readdirSync(outside).sort();

describe("#3 waveform cache bound to the real data dir", () => {
  it("the cache root is <realpath(dataDir)>/media-cache, created as a real directory", () => {
    const linkedData = path.join(root, "data-link");
    fs.symlinkSync(dataDir, linkedData);
    const dir = mediaCacheDir(linkedData, { create: true });
    expect(dir).toBe(path.join(dataDir, "media-cache"));
    expect(fs.lstatSync(dir!).isDirectory()).toBe(true);
  });

  it("a symlinked cache root is refused: nothing is read from it", () => {
    fs.symlinkSync(outside, path.join(dataDir, "media-cache"));
    expect(mediaCacheDir(dataDir, { create: true })).toBeNull();
    const input = path.join(attDir, "att_a-a.wav");
    fs.writeFileSync(input, "x");
    fs.writeFileSync(path.join(outside, cacheName(input, 100)), FORGED);
    expect(readCachedPeaks(input, dataDir, 100)).toBeNull();
  });

  it("a symlinked cache FILE is never followed on read", () => {
    const cache = mediaCacheDir(dataDir, { create: true })!;
    const input = path.join(attDir, "att_b-b.wav");
    fs.writeFileSync(input, "x");
    fs.writeFileSync(path.join(outside, "forged.json"), FORGED);
    fs.symlinkSync(path.join(outside, "forged.json"), path.join(cache, cacheName(input, 100)));
    expect(readCachedPeaks(input, dataDir, 100)).toBeNull();
    // a hard link to a file elsewhere is not a cache entry either
    fs.rmSync(path.join(cache, cacheName(input, 100)));
    fs.linkSync(path.join(outside, "forged.json"), path.join(cache, cacheName(input, 100)));
    expect(readCachedPeaks(input, dataDir, 100)).toBeNull();
  });

  it("a genuine cache entry is read", () => {
    const cache = mediaCacheDir(dataDir, { create: true })!;
    const input = path.join(attDir, "att_c-c.wav");
    fs.writeFileSync(input, "x");
    fs.writeFileSync(path.join(cache, cacheName(input, 100)), FORGED);
    expect(readCachedPeaks(input, dataDir, 100)?.values).toHaveLength(3);
  });

  describe.skipIf(!FFMPEG)("with real ffmpeg", () => {
    const tone = () => {
      const f = path.join(attDir, "att_t-tone.wav");
      execFileSync(FFMPEG!, ["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "sine=frequency=440:duration=1", f]);
      return f;
    };

    it("symlinked cache root: decodes, ignores the planted entry, writes nothing outside", async () => {
      const f = tone();
      fs.symlinkSync(outside, path.join(dataDir, "media-cache"));
      fs.writeFileSync(path.join(outside, cacheName(f, 50)), JSON.stringify({ peaksPerSecond: 50, values: [0.999] }));
      const before = listOutside();
      const peaks = await computePeaks(FFMPEG!, f, { peaksPerSecond: 50, inputRoots: [attDir], cacheDataDir: dataDir, durationHintMs: 1000 });
      expect(peaks.values.length).toBeGreaterThan(30);
      expect(listOutside()).toEqual(before);
      expect(fs.readFileSync(path.join(outside, cacheName(f, 50)), "utf8")).toContain("0.999");
    });

    it("symlinked cache file: not read, not written through (the target stays untouched); atomic publish", async () => {
      const f = tone();
      const cache = mediaCacheDir(dataDir, { create: true })!;
      const target = path.join(outside, "victim.json");
      fs.writeFileSync(target, "ORIGINAL");
      fs.symlinkSync(target, path.join(cache, cacheName(f, 50)));
      const peaks = await computePeaks(FFMPEG!, f, { peaksPerSecond: 50, inputRoots: [attDir], cacheDataDir: dataDir, durationHintMs: 1000 });
      expect(peaks.values.length).toBeGreaterThan(30);
      expect(fs.readFileSync(target, "utf8")).toBe("ORIGINAL");
      // the link was replaced by a regular cache file; no temp files left behind
      const entry = path.join(cache, cacheName(f, 50));
      expect(fs.lstatSync(entry).isSymbolicLink()).toBe(false);
      expect(fs.readdirSync(cache).filter((n) => n.endsWith(".tmp"))).toEqual([]);
      expect(readCachedPeaks(f, dataDir, 50)?.values).toEqual(peaks.values);
    });
  });
});

/* ------------------------------------------------------------------ */
/* #5 faster-whisper word timestamps on the production path             */
/* ------------------------------------------------------------------ */

/** A stand-in python: dumps a fixed faster-whisper JSON fixture to the output path the engine passes. */
function fakePython(fixture: unknown): string {
  const fixtureFile = path.join(root, `fixture-${crypto.randomBytes(3).toString("hex")}.json`);
  fs.writeFileSync(fixtureFile, JSON.stringify(fixture));
  const bin = path.join(root, `python-${crypto.randomBytes(3).toString("hex")}`);
  // argv: -c <script> <wav> <outJson> <lang>
  fs.writeFileSync(bin, `#!/bin/sh\ncase "$2" in *word_timestamps=True*) ;; *) echo "no word timestamps requested" >&2; exit 3;; esac\ncp "${fixtureFile}" "$4"\n`, { mode: 0o755 });
  return bin;
}

describe("#5 production transcription: faster-whisper word timestamps", () => {
  const wav = () => {
    const f = path.join(root, "audio.wav");
    fs.writeFileSync(f, "RIFF");
    return f;
  };

  it("runs faster-whisper with word_timestamps and parses its word JSON (word precision)", async () => {
    const python = fakePython({ segments: [{ start: 0, end: 1.2, text: " 你好 世界", words: [{ start: 0.08, end: 0.52, word: " 你好" }, { start: 0.6, end: 1.18, word: " 世界" }] }] });
    const engine = buildTranscribeEngine(() => ({ engine: "faster-whisper", ready: true, pythonPath: python, pythonModule: "faster_whisper" }));
    const out = await engine(wav(), "zh", 1200);
    expect(out.precision).toBe("word");
    expect(out.engine).toBe("faster-whisper");
    expect(out.words.map((w) => [w.text, w.startMs, w.endMs])).toEqual([
      ["你好", 80, 520],
      ["世界", 600, 1180],
    ]);
  });

  it("the bundled local runtime with the faster_whisper module uses the same word path", async () => {
    const python = fakePython({ segments: [{ start: 0, end: 0.5, text: "Hi", words: [{ start: 0.1, end: 0.4, word: "Hi" }] }] });
    const engine = buildTranscribeEngine(() => ({ engine: "local-whisper", ready: true, pythonPath: python, pythonModule: "faster_whisper" }));
    const out = await engine(wav(), undefined, 500);
    expect(out).toMatchObject({ precision: "word", words: [{ text: "Hi", startMs: 100, endMs: 400 }] });
  });

  it("degrades to segment precision ONLY when no word timestamps come back", async () => {
    const python = fakePython({ segments: [{ start: 0, end: 2, text: "没有 词级 时间戳" }] });
    const engine = buildTranscribeEngine(() => ({ engine: "faster-whisper", ready: true, pythonPath: python, pythonModule: "faster_whisper" }));
    const out = await engine(wav(), "zh", 2000);
    expect(out.precision).toBe("segment");
    expect(out.words.map((w) => w.text).join("")).toBe("没有词级时间戳");
    // spread inside the segment's own time range
    expect(out.words[0]!.startMs).toBe(0);
    expect(out.words.at(-1)!.endMs).toBe(2000);
  });

  it("a failing faster-whisper run is a structured error, not an empty transcript", async () => {
    const bin = path.join(root, "python-broken");
    fs.writeFileSync(bin, "#!/bin/sh\necho boom >&2\nexit 2\n", { mode: 0o755 });
    const engine = buildTranscribeEngine(() => ({ engine: "faster-whisper", ready: true, pythonPath: bin, pythonModule: "faster_whisper" }));
    await expect(engine(wav(), "zh", 1000)).rejects.toMatchObject({ code: "TRANSCRIBE_FAILED" });
  });
});
