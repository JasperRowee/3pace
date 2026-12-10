import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { computeEdl, createDefaultMediaProject, type MediaProjectV2 } from "@3pace/shared";
import {
  MediaDirectorError,
  assertFfmpegArgv,
  buildSrt,
  buildTimelineRenderArgv,
  computePeaks,
  parseFasterWhisperJson,
  parseWhisperCliJson,
  probeMediaFile,
  renderMediaTimeline,
  resolveFfmpegBinary,
  resolveFfprobeBinary,
  runFfmpegJob,
  wordsFromPlainText,
} from "./media-director.ts";

const FFMPEG = resolveFfmpegBinary();
const FFPROBE = resolveFfprobeBinary();
const hasFfmpeg = Boolean(FFMPEG && FFPROBE);

let root: string;
let attDir: string;
let tmp: string;
beforeAll(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "3pace-media-rt-"));
  attDir = path.join(root, "attachments");
  tmp = path.join(root, "job");
  fs.mkdirSync(attDir, { recursive: true });
  fs.mkdirSync(tmp, { recursive: true });
  fs.writeFileSync(path.join(attDir, "att_v-in.mp4"), Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from("ftypisom"), Buffer.alloc(16)]));
});
afterAll(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));

const ctx = () => ({ inputRoots: [attDir, tmp], outputRoot: tmp });
const IN = (f: string) => ["-f", "mov", "-protocol_whitelist", "file", "-enable_drefs", "0", "-i", f];
const ok = (extra: string[] = []) => ["-y", "-hide_banner", "-loglevel", "error", ...IN(path.join(attDir, "att_v-in.mp4")), ...extra, path.join(tmp, "out.mp4")];

describe("ffmpeg argv allowlist (never a shell, never a protocol, never outside the sandbox)", () => {
  it("accepts the argv the renderer builds", () => {
    expect(() => assertFfmpegArgv(ok(["-filter_complex", "[0:v:0]trim=start=0.000:end=1.000,setpts=PTS-STARTPTS[v0]", "-map", "[v0]", "-c:v", "libx264", "-f", "mp4"]), ctx())).not.toThrow();
  });

  it.each([
    ["shell metachar in a value", () => ok(["-c:v", "libx264; rm -rf /"])],
    ["command substitution", () => ["-i", "$(whoami)", path.join(tmp, "o.mp4")]],
    ["http input", () => ["-i", "http://evil/x.mp4", path.join(tmp, "o.mp4")]],
    ["concat protocol", () => ["-i", `concat:${path.join(attDir, "att_v-in.mp4")}|/etc/passwd`, path.join(tmp, "o.mp4")]],
    ["protocol whitelist", () => ok(["-protocol_whitelist", "file,http"])],
    ["dump attachment", () => ok(["-dump_attachment:t", ""])],
    ["movie= filter source reads arbitrary files", () => ok(["-filter_complex", "movie=/etc/passwd[x]"])],
    ["amovie=", () => ok(["-af", "amovie=/etc/hosts"])],
    ["subtitles with a path", () => ok(["-vf", "subtitles=/etc/passwd"])],
    ["quoted filter args", () => ok(["-vf", "drawtext=text='x'"])],
    ["traversal input", () => [...IN(path.join(attDir, "..", "..", "etc", "passwd")), path.join(tmp, "o.mp4")]],
    ["relative input", () => [...IN("att_v-in.mp4"), path.join(tmp, "o.mp4")]],
    ["output outside the job dir", () => ok().slice(0, -1).concat(path.join(attDir, "evil.mp4"))],
    ["unknown option", () => ok(["-attach", "/etc/passwd"])],
    ["format lavfi", () => ["-f", "lavfi", "-i", "testsrc", path.join(tmp, "o.mp4")]],
  ])("refuses %s", (_name, argv) => {
    expect(() => assertFfmpegArgv((argv as () => string[])(), ctx())).toThrow(MediaDirectorError);
  });

  it("refuses a symlink inside the attachments dir that points outside", () => {
    const outside = path.join(root, "secret.mp4");
    fs.writeFileSync(outside, "secret");
    const link = path.join(attDir, "att_link-x.mp4");
    fs.symlinkSync(outside, link);
    expect(() => assertFfmpegArgv([...IN(link), path.join(tmp, "o.mp4")], ctx())).toThrow(/sandbox|沙箱/);
  });
});

describe("subtitle text never reaches a filter string", () => {
  it("SRT escapes override tags / arrows and the burn filter is the fixed file name only", () => {
    const srt = buildSrt([{ startMs: 0, endMs: 1500, text: "'),drawtext=text=pwn {\\b1} --> x\\N" }]);
    expect(srt).toContain("00:00:00,000 --> 00:00:01,500");
    expect(srt).not.toMatch(/\{|\}|\\N|--> x/);
    const p = sampleProject();
    p.timeline.cues.push({ id: "cue_1", trackId: "trk_s1", startMs: 0, endMs: 900, text: "'),drawtext=text=pwn" });
    const built = buildTimelineRenderArgv(p, computeEdl(p), new Map([["ast_v", { path: path.join(attDir, "att_v-in.mp4"), kind: "video", hasAudio: true, hasVideo: true }]]), {
      tmpDir: tmp,
      outPath: path.join(tmp, "out.mp4"),
      format: "mp4",
      subtitles: "burn",
      videoEncoder: "libx264",
      subtitlesTrackId: "trk_s1",
    });
    const joined = built.argv.join(" ");
    expect(joined).not.toContain("pwn");
    expect(joined).toContain("subtitles=subs.srt");
    expect(built.files["subs.srt"]).toContain("pwn");
    expect(() => assertFfmpegArgv(built.argv, ctx())).not.toThrow();
  });
});

function sampleProject(): MediaProjectV2 {
  const p = createDefaultMediaProject("t");
  p.timeline.assets.push({ id: "ast_v", kind: "video", src: "/api/attachments/att_v/in.mp4", name: "in.mp4", durationMs: 3000, hasAudio: true, hasVideo: true });
  p.timeline.clips.push({ id: "clp_1", trackId: "trk_v1", assetId: "ast_v", startMs: 0, inMs: 0, outMs: 3000, gainDb: 0 });
  return p;
}

describe("job runner: serial, bounded, cleaned up", () => {
  const fake = (name: string, body: string) => {
    const f = path.join(root, name);
    fs.writeFileSync(f, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
    return f;
  };

  it("runs jobs one at a time", async () => {
    const log = path.join(tmp, "order.log");
    const bin = fake("fake-ff-serial", `echo start >> "${log}"; sleep 0.3; echo end >> "${log}"; : > "$1"`);
    const out1 = path.join(tmp, "a.mp4");
    const out2 = path.join(tmp, "b.mp4");
    await Promise.all([
      runFfmpegJob(bin, [out1], { cwd: tmp, timeoutMs: 5000, skipArgvCheck: true }),
      runFfmpegJob(bin, [out2], { cwd: tmp, timeoutMs: 5000, skipArgvCheck: true }),
    ]);
    expect(fs.readFileSync(log, "utf8").trim().split("\n")).toEqual(["start", "end", "start", "end"]);
  });

  it("kills the whole process group on timeout and reports it", async () => {
    const pidFile = path.join(tmp, "child.pid");
    const bin = fake("fake-ff-hang", `sleep 30 & echo $! > "${pidFile}"; wait`);
    const t0 = Date.now();
    // 1.5 s: the script must have written its child's pid before the deadline even on a loaded machine
    await expect(runFfmpegJob(bin, [], { cwd: tmp, timeoutMs: 1500, skipArgvCheck: true })).rejects.toThrow(/超时|timed out/i);
    expect(Date.now() - t0).toBeLessThan(5000);
    const child = Number(fs.readFileSync(pidFile, "utf8"));
    let alive = true;
    for (let i = 0; i < 40 && alive; i += 1) {
      try {
        process.kill(child, 0);
        await new Promise((r) => setTimeout(r, 50));
      } catch {
        alive = false;
      }
    }
    expect(alive).toBe(false);
  });

  it("refuses a non-allowlisted argv before anything is spawned", async () => {
    const marker = path.join(root, "spawned");
    const bin = fake("fake-ff-marker", `: > "${marker}"`);
    await expect(runFfmpegJob(bin, ["-i", "http://x", path.join(tmp, "o.mp4")], { cwd: tmp, timeoutMs: 2000, inputRoots: [attDir], outputRoot: tmp })).rejects.toThrow(MediaDirectorError);
    expect(fs.existsSync(marker)).toBe(false);
  });

  it("without ffmpeg the render fails with 503 FFMPEG_MISSING and leaves no temp dir", async () => {
    // asserted on this job's own parent dir (a shared TMPDIR may hold other suites' dirs with the same prefix)
    const jobs = fs.mkdtempSync(path.join(root, "jobs-"));
    await expect(
      renderMediaTimeline(root, sampleProject(), { ffmpegPath: null, resolveAsset: () => null, title: "x", format: "mp4", workDir: jobs }),
    ).rejects.toMatchObject({ statusCode: 503, code: "FFMPEG_MISSING" });
    expect(fs.readdirSync(jobs)).toEqual([]);
  });
});

describe("transcription parsing", () => {
  it("whisper.cpp -oj (-ml 1) → words with ms times", () => {
    const words = parseWhisperCliJson({
      transcription: [
        { offsets: { from: 0, to: 420 }, text: " 大家" },
        { offsets: { from: 420, to: 900 }, text: "好" },
        { offsets: { from: 900, to: 900 }, text: "" },
      ],
    });
    expect(words.map((w) => [w.text, w.startMs, w.endMs])).toEqual([["大家", 0, 420], ["好", 420, 900]]);
    expect(words.every((w) => /^w_/.test(w.id))).toBe(true);
  });

  it("faster-whisper word_timestamps → words", () => {
    const words = parseFasterWhisperJson({ segments: [{ start: 0, end: 1.2, words: [{ start: 0, end: 0.5, word: " Hello" }, { start: 0.5, end: 1.2, word: " world" }] }] });
    expect(words.map((w) => [w.text, w.startMs, w.endMs])).toEqual([["Hello", 0, 500], ["world", 500, 1200]]);
  });

  it("text-only engines → evenly spread words, marked as segment precision by the caller", () => {
    const words = wordsFromPlainText("大家好。今天 we ship", 6000);
    expect(words.map((w) => w.text)).toEqual(["大", "家", "好。", "今", "天", "we", "ship"]);
    expect(words[0]!.startMs).toBe(0);
    expect(words.at(-1)!.endMs).toBe(6000);
    for (let i = 1; i < words.length; i += 1) expect(words[i]!.startMs).toBeGreaterThanOrEqual(words[i - 1]!.endMs);
  });
});

describe.skipIf(!hasFfmpeg)("real ffmpeg: probe, peaks, trim + cut + mix + subtitles", () => {
  let video: string;
  let tone: string;
  beforeAll(() => {
    video = path.join(attDir, "att_src-clip.mp4");
    tone = path.join(attDir, "att_tone-bed.wav");
    // fixtures are produced by the test directly (lavfi is never accepted by the guarded renderer)
    execFileSync(FFMPEG!, ["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "testsrc=size=320x240:rate=24:duration=3", "-f", "lavfi", "-i", "sine=frequency=440:duration=3", "-shortest", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", video]);
    execFileSync(FFMPEG!, ["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "sine=frequency=220:duration=1", "-f", "lavfi", "-i", "anullsrc=r=8000:cl=mono", "-filter_complex", "[0:a][1:a]concat=n=2:v=0:a=1,atrim=0:2[a]", "-map", "[a]", tone]);
  });

  it("probes duration / streams", async () => {
    const info = await probeMediaFile(FFPROBE!, video, { inputRoots: [attDir] });
    expect(info.hasVideo).toBe(true);
    expect(info.hasAudio).toBe(true);
    expect(info.width).toBe(320);
    expect(Math.abs(info.durationMs - 3000)).toBeLessThan(120);
  });

  it("peaks: loud first second, silent second second → detectable silence", async () => {
    const peaks = await computePeaks(FFMPEG!, tone, { peaksPerSecond: 50, inputRoots: [attDir] });
    expect(peaks.peaksPerSecond).toBe(50);
    expect(peaks.values.length).toBeGreaterThanOrEqual(95);
    // lavfi sine default amplitude is 1/8
    expect(Math.max(...peaks.values.slice(5, 45))).toBeGreaterThan(0.1);
    expect(Math.max(...peaks.values.slice(60, 95))).toBeLessThan(0.01);
  });

  it("renders the EDL: a 3 s clip with a 1 s cut → 2 s MP4 with audio and a soft subtitle track", async () => {
    const p = createDefaultMediaProject("render");
    p.timeline.assets.push(
      { id: "ast_v", kind: "video", src: "/api/attachments/att_src/clip.mp4", name: "clip.mp4", durationMs: 3000, hasAudio: true, hasVideo: true },
      { id: "ast_m", kind: "audio", src: "/api/attachments/att_tone/bed.wav", name: "bed.wav", durationMs: 2000, hasAudio: true, hasVideo: false },
    );
    p.timeline.clips.push(
      { id: "clp_1", trackId: "trk_v1", assetId: "ast_v", startMs: 0, inMs: 0, outMs: 3000, gainDb: 0 },
      { id: "clp_2", trackId: "trk_a1", assetId: "ast_m", startMs: 0, inMs: 0, outMs: 1500, gainDb: -6 },
    );
    p.timeline.cuts.push({ id: "cut_1", assetId: "ast_v", startMs: 500, endMs: 1500, reason: "text_delete" });
    p.timeline.cues.push({ id: "cue_1", trackId: "trk_s1", startMs: 1600, endMs: 2400, text: "你好 · 3pace" });
    const jobs = fs.mkdtempSync(path.join(root, "jobs-"));
    const out = await renderMediaTimeline(root, p, {
      ffmpegPath: FFMPEG,
      workDir: jobs,
      resolveAsset: (a) => ({ path: a.id === "ast_v" ? video : tone, kind: a.kind, hasAudio: a.hasAudio, hasVideo: a.hasVideo }),
      title: "成片",
      format: "mp4",
      subtitlesTrackId: "trk_s1",
      docId: "doc_x",
    });
    expect(out.url).toMatch(/^\/api\/attachments\/att_[0-9a-f]+\/.+\.mp4$/);
    expect(["burned", "soft"]).toContain(out.subtitles);
    const file = path.join(root, "attachments", out.storedName);
    const info = await probeMediaFile(FFPROBE!, file, { inputRoots: [path.join(root, "attachments")] });
    expect(Math.abs(info.durationMs - 2000)).toBeLessThanOrEqual(50);
    expect(info.hasAudio).toBe(true);
    if (out.subtitles === "soft") {
      const streams = execFileSync(FFPROBE!, ["-v", "error", "-show_entries", "stream=codec_type", "-of", "csv=p=0", file], { encoding: "utf8" });
      expect(streams).toMatch(/subtitle/);
    }
    // provenance recorded so the download goes through the export-artifact ACL
    const reg = JSON.parse(fs.readFileSync(path.join(root, "export-artifacts.json"), "utf8")) as Record<string, { docId: string }>;
    expect(reg[out.storedName]?.docId).toBe("doc_x");
    expect(fs.readdirSync(jobs)).toEqual([]);
  }, 60_000);
});
