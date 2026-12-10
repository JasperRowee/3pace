import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  MediaDirectorError,
  assertFfmpegArgv,
  computePeaks,
  ffmpegInputArgs,
  probeMediaFile,
  resolveFfmpegBinary,
  resolveFfprobeBinary,
  runFfmpegJob,
  sniffMediaContainer,
} from "./media-director.ts";

/**
 * Track 8 · Astra REJECT round 2 · #2: the FFmpeg sandbox covers what a container can reference, not only the
 * explicit argv paths: (a) import checks extension AND magic bytes; (b) every ffmpeg / ffprobe input names an
 * allowlisted demuxer and `-protocol_whitelist file` (no auto-probed playlist / concat / network demuxer); (c) on
 * macOS both binaries run under a sandbox profile: no network, reads limited to the sandbox roots + system paths,
 * writes limited to the job dir.
 */
const FFMPEG = resolveFfmpegBinary();
const FFPROBE = resolveFfprobeBinary();
const hasFfmpeg = Boolean(FFMPEG && FFPROBE);

let root: string;
let attDir: string;
let work: string;
let secretDir: string;
beforeAll(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "3pace-media-sbx-")));
  attDir = path.join(root, "attachments");
  work = path.join(root, "job");
  secretDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "3pace-media-secret-")));
  fs.mkdirSync(attDir, { recursive: true });
  fs.mkdirSync(work, { recursive: true });
  fs.writeFileSync(path.join(secretDir, "secret.txt"), "TOP-SECRET-LINE\n");
});
afterAll(() => {
  for (const d of [root, secretDir]) fs.rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

const write = (name: string, bytes: Buffer | string) => {
  const f = path.join(attDir, name);
  fs.writeFileSync(f, bytes);
  return f;
};
const MP4 = Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from("ftypisom"), Buffer.alloc(16)]);
const WAV = Buffer.concat([Buffer.from("RIFF"), Buffer.alloc(4), Buffer.from("WAVEfmt "), Buffer.alloc(16)]);
const MP3 = Buffer.concat([Buffer.from("ID3"), Buffer.alloc(20)]);
const PNG = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");
const JPG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10]);
const WEBM = Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42]);

describe("import: extension + container magic", () => {
  it("accepts real containers and maps them to a fixed demuxer", () => {
    expect(sniffMediaContainer(write("att_a-a.mp4", MP4))).toMatchObject({ demuxer: "mov" });
    expect(sniffMediaContainer(write("att_a-a.mov", MP4))).toMatchObject({ demuxer: "mov" });
    expect(sniffMediaContainer(write("att_a-a.m4a", MP4))).toMatchObject({ demuxer: "mov" });
    expect(sniffMediaContainer(write("att_a-a.wav", WAV))).toMatchObject({ demuxer: "wav" });
    expect(sniffMediaContainer(write("att_a-a.mp3", MP3))).toMatchObject({ demuxer: "mp3" });
    expect(sniffMediaContainer(write("att_a-a.png", PNG))).toMatchObject({ demuxer: "png_pipe" });
    expect(sniffMediaContainer(write("att_a-a.jpg", JPG))).toMatchObject({ demuxer: "jpeg_pipe" });
    expect(sniffMediaContainer(write("att_a-a.webm", WEBM))).toMatchObject({ demuxer: "matroska" });
  });

  it.each([
    ["HLS playlist named .mp4", "att_e-hls.mp4", "#EXTM3U\n#EXTINF:1,\nhttp://evil.example/x.ts\n"],
    ["ffconcat list named .mov", "att_e-cc.mov", "ffconcat version 1.0\nfile '/etc/hosts'\n"],
    ["HTML named .mp3", "att_e-x.mp3", "<html>hi</html>"],
    ["MP4 bytes named .wav", "att_e-y.wav", MP4],
    ["unknown extension", "att_e-z.m3u8", "#EXTM3U\n"],
  ])("refuses %s", (_n, name, bytes) => {
    expect(sniffMediaContainer(write(name, bytes as Buffer | string))).toBeNull();
  });
});

describe("argv: every input has a fixed demuxer and file-only protocols", () => {
  const out = () => path.join(work, "o.mp4");
  it("accepts the canonical input prefix", () => {
    const f = write("att_ok-in.mp4", MP4);
    expect(ffmpegInputArgs(f)).toEqual(["-f", "mov", "-protocol_whitelist", "file", "-enable_drefs", "0", "-i", f]);
    expect(() => assertFfmpegArgv(["-y", ...ffmpegInputArgs(f), "-c:v", "copy", out()], { inputRoots: [attDir], outputRoot: work })).not.toThrow();
  });

  it.each([
    ["an auto-probed input (no -f)", (f: string) => ["-protocol_whitelist", "file", "-i", f, out()]],
    ["no protocol whitelist", (f: string) => ["-f", "mov", "-i", f, out()]],
    ["a wider protocol whitelist", (f: string) => ["-f", "mov", "-protocol_whitelist", "file,http", "-i", f, out()]],
    ["a playlist demuxer", (f: string) => ["-f", "hls", "-protocol_whitelist", "file", "-i", f, out()]],
    ["mov references enabled", (f: string) => ["-f", "mov", "-protocol_whitelist", "file", "-enable_drefs", "1", "-i", f, out()]],
  ])("refuses %s", (_n, argv) => {
    const f = write("att_ok-in2.mp4", MP4);
    expect(() => assertFfmpegArgv(argv(f), { inputRoots: [attDir], outputRoot: work })).toThrow(MediaDirectorError);
  });

  it("an input whose bytes are not the allowlisted container is refused before spawning", () => {
    const f = write("att_e-hls2.mp4", "#EXTM3U\n#EXTINF:1,\n/etc/hosts\n");
    expect(() => ffmpegInputArgs(f)).toThrow(MediaDirectorError);
  });
});

describe.skipIf(!hasFfmpeg)("real ffmpeg / ffprobe never follow references inside a disguised container", () => {
  it("probe and peaks of a playlist / concat list disguised as media fail instead of reading what they reference", async () => {
    const hls = write("att_e-real.mp4", `#EXTM3U\n#EXT-X-TARGETDURATION:1\n#EXTINF:1,\n${path.join(secretDir, "secret.txt")}\n#EXT-X-ENDLIST\n`);
    await expect(probeMediaFile(FFPROBE!, hls, { inputRoots: [attDir] })).rejects.toThrow();
    await expect(computePeaks(FFMPEG!, hls, { peaksPerSecond: 50, inputRoots: [attDir], cacheDataDir: root, durationHintMs: 1000 })).rejects.toThrow();
  });

  it("a genuine file still probes (regression)", async () => {
    const f = path.join(attDir, "att_g-tone.wav");
    execFileSync(FFMPEG!, ["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "sine=frequency=440:duration=1", f]);
    const p = await probeMediaFile(FFPROBE!, f, { inputRoots: [attDir] });
    expect(Math.abs(p.durationMs - 1000)).toBeLessThan(80);
    expect(p.hasAudio).toBe(true);
    const peaks = await computePeaks(FFMPEG!, f, { peaksPerSecond: 50, inputRoots: [attDir], cacheDataDir: root, durationHintMs: 1000 });
    expect(peaks.values.length).toBeGreaterThan(30);
  });
});

describe.skipIf(process.platform !== "darwin" || !fs.existsSync("/usr/bin/sandbox-exec"))("process sandbox (macOS)", () => {
  // a stand-in binary that tries to read the file named by its argument
  const reader = () => {
    const f = path.join(root, "fake-reader");
    fs.writeFileSync(f, `#!/bin/sh\ncat "$1" > /dev/null\n`, { mode: 0o755 });
    return f;
  };

  it("the job process cannot read files outside the sandbox roots", async () => {
    await expect(runFfmpegJob(reader(), [path.join(secretDir, "secret.txt")], { cwd: work, timeoutMs: 5000, skipArgvCheck: true, inputRoots: [attDir], outputRoot: work })).rejects.toThrow();
  });

  it("…but can read inside them", async () => {
    const inside = write("att_r-ok.mp4", MP4);
    await expect(runFfmpegJob(reader(), [inside], { cwd: work, timeoutMs: 5000, skipArgvCheck: true, inputRoots: [attDir], outputRoot: work })).resolves.toBeUndefined();
  });

  it("the job process cannot write outside its job dir", async () => {
    const f = path.join(root, "fake-writer");
    fs.writeFileSync(f, `#!/bin/sh\necho x > "$1"\n`, { mode: 0o755 });
    const target = path.join(secretDir, "planted.txt");
    await expect(runFfmpegJob(f, [target], { cwd: work, timeoutMs: 5000, skipArgvCheck: true, inputRoots: [attDir], outputRoot: work })).rejects.toThrow();
    expect(fs.existsSync(target)).toBe(false);
  });
});
