import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { computeEdl, createDefaultMediaProject, normalizeSceneAnimation, type MediaProjectV2 } from "@3pace/shared";
import {
  assertFfmpegArgv,
  buildLosslessConcatArgv,
  buildStoryboardRenderArgv,
  probeMediaFile,
  renderMediaTimeline,
  renderStoryboardToMp4,
  resolveFfmpegBinary,
  resolveFfprobeBinary,
  solidPng,
  trustedAttachmentsDir,
} from "./media-director.ts";

/**
 * Track 8 · Astra rework (runtime): attachments root bound to the dataDir, concat lists checked like `-i` inputs,
 * the lossless (stream copy) path, every video track composed by the shared priority rule, the legacy storyboard
 * render on the same guarded runner + publish path, and temp-dir cleanup asserted on the job's own dir.
 */
const FFMPEG = resolveFfmpegBinary();
const FFPROBE = resolveFfprobeBinary();
const hasFfmpeg = Boolean(FFMPEG && FFPROBE);

let root: string;
let attDir: string;
let work: string;
let outside: string;
beforeAll(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "3pace-media-rw-"));
  outside = fs.mkdtempSync(path.join(os.tmpdir(), "3pace-media-rw-out-"));
  attDir = path.join(root, "attachments");
  work = path.join(root, "work");
  fs.mkdirSync(attDir, { recursive: true });
  fs.mkdirSync(work, { recursive: true });
  fs.writeFileSync(path.join(attDir, "att_v-in.mp4"), Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from("ftypisom"), Buffer.alloc(16)]));
});
afterAll(() => {
  for (const d of [root, outside]) fs.rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

describe("sandbox roots", () => {
  it("trustedAttachmentsDir: the real child of the real dataDir, refusing a symlinked attachments root", () => {
    expect(trustedAttachmentsDir(root)).toBe(path.join(fs.realpathSync(root), "attachments"));
    const evil = fs.mkdtempSync(path.join(os.tmpdir(), "3pace-media-rw-evil-"));
    try {
      fs.mkdirSync(path.join(outside, "att"), { recursive: true });
      fs.writeFileSync(path.join(outside, "att", "att_x-secret.mp4"), "s");
      fs.symlinkSync(path.join(outside, "att"), path.join(evil, "attachments"));
      expect(trustedAttachmentsDir(evil)).toBeNull();
      // even when a caller passes the symlinked root, the guard refuses inputs under it
      expect(() =>
        assertFfmpegArgv(["-f", "mov", "-protocol_whitelist", "file", "-i", path.join(evil, "attachments", "att_x-secret.mp4"), path.join(work, "o.mp4")], { inputRoots: [path.join(evil, "attachments")], outputRoot: work }),
      ).toThrow(/沙箱/);
    } finally {
      fs.rmSync(evil, { recursive: true, force: true });
    }
  });

  it("concat lists are opened and every listed file must be inside the input roots", () => {
    const list = path.join(work, "list.ffconcat");
    fs.writeFileSync(list, `ffconcat version 1.0\nfile '${path.join(attDir, "att_v-in.mp4")}'\ninpoint 0.000\noutpoint 1.000\n`);
    const argv = ["-y", "-f", "concat", "-safe", "0", "-protocol_whitelist", "file", "-i", list, "-map", "0:v:0", "-c:v", "copy", "-c:a", "copy", path.join(work, "o.mp4")];
    expect(() => assertFfmpegArgv(argv, { inputRoots: [attDir, work], outputRoot: work })).not.toThrow();
    fs.writeFileSync(path.join(outside, "x.mp4"), "x");
    for (const body of [`file '${path.join(outside, "x.mp4")}'`, "file 'http://evil.example/x.mp4'", "file 'subdir/../../x.mp4'", `file '${path.join(attDir, "att_v-in.mp4")}'\nfile 'concat:/etc/passwd'`]) {
      fs.writeFileSync(list, `ffconcat version 1.0\n${body}\n`);
      expect(() => assertFfmpegArgv(argv, { inputRoots: [attDir, work], outputRoot: work }), body).toThrow(/FFmpeg 参数被拒绝/);
    }
    // the concat demuxer auto-probes each listed file: a playlist disguised as .mp4 inside the roots is refused too
    fs.writeFileSync(path.join(attDir, "att_h-pl.mp4"), "#EXTM3U\n#EXTINF:1,\n/etc/hosts\n");
    fs.writeFileSync(list, `ffconcat version 1.0\nfile '${path.join(attDir, "att_h-pl.mp4")}'\n`);
    expect(() => assertFfmpegArgv(argv, { inputRoots: [attDir, work], outputRoot: work })).toThrow(/非音视频容器/);
    // `-safe 0` / `-f concat` are only legal as the concat input pair
    expect(() => assertFfmpegArgv(["-safe", "0", "-i", path.join(attDir, "att_v-in.mp4"), path.join(work, "o.mp4")], { inputRoots: [attDir], outputRoot: work })).toThrow();
  });

  it("lossless argv: concat demuxer + stream copy, list quoting escapes the path", () => {
    const weird = path.join(attDir, "att_q-it's.mp4");
    fs.writeFileSync(weird, Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from("ftypisom"), Buffer.alloc(16)]));
    const built = buildLosslessConcatArgv({ input: weird, segments: [{ srcStartMs: 1000, srcEndMs: 3000 }, { srcStartMs: 4000, srcEndMs: 9000 }], hasAudio: true, tmpDir: work, outPath: path.join(work, "o.mp4"), format: "mp4" });
    expect(built.files["list.ffconcat"]).toBe(`ffconcat version 1.0\nfile '${weird.replace(/'/g, "'\\''")}'\ninpoint 1.000\noutpoint 3.000\nfile '${weird.replace(/'/g, "'\\''")}'\ninpoint 4.000\noutpoint 9.000\n`);
    expect(built.argv).toEqual(["-y", "-hide_banner", "-loglevel", "error", "-f", "concat", "-safe", "0", "-protocol_whitelist", "file", "-i", path.join(work, "list.ffconcat"), "-map", "0:v:0", "-map", "0:a:0?", "-c:v", "copy", "-c:a", "copy", "-movflags", "+faststart", "-f", "mp4", path.join(work, "o.mp4")]);
    fs.writeFileSync(path.join(work, "list.ffconcat"), built.files["list.ffconcat"]!);
    expect(() => assertFfmpegArgv(built.argv, { inputRoots: [attDir, work], outputRoot: work })).not.toThrow();
  });

  it("storyboard argv: images only (solid scenes become generated PNGs), no lavfi, no drawtext, animation via a fixed .ass file", () => {
    const anim = normalizeSceneAnimation({ layers: [{ id: "t", kind: "text", text: "x'),drawtext=text=pwn", keyframes: [{ atMs: 0, x: 1, y: 1 }] }] })!;
    const built = buildStoryboardRenderArgv({
      scenes: [
        { raster: path.join(work, "scene_0.png"), durationMs: 1000, animation: anim },
        { raster: path.join(work, "scene_1.png"), durationMs: 1500 },
      ],
      width: 640,
      height: 360,
      fps: 24,
      encoder: "libx264",
      tmpDir: work,
      outPath: path.join(work, "out.mp4"),
      burnAnimation: true,
    });
    const joined = built.argv.join(" ");
    expect(joined).not.toMatch(/lavfi|drawtext|color=c=/);
    expect(joined).toMatch(/subtitles=anim\.ass/);
    expect(built.files["anim.ass"]).toContain("x'),drawtext=text=pwn");
    for (const p of ["scene_0.png", "scene_1.png"]) fs.writeFileSync(path.join(work, p), "x");
    expect(() => assertFfmpegArgv(built.argv, { inputRoots: [work], outputRoot: work })).not.toThrow();
    expect(built.durationMs).toBe(2500);
  });
});

describe.skipIf(!hasFfmpeg)("real ffmpeg (rework)", () => {
  let gop1: string;
  let gopSilent: string;
  let longGop: string;
  let red: string;
  let blue: string;
  beforeAll(() => {
    gopSilent = path.join(attDir, "att_gs-silent.mp4");
    execFileSync(FFMPEG!, ["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "testsrc=size=320x240:rate=25:duration=4", "-c:v", "libx264", "-g", "1", "-pix_fmt", "yuv420p", gopSilent]);
    // 2 s red then 2 s blue in ONE long GOP (a single keyframe at 0, no scene-cut keyframe), with audio
    longGop = path.join(attDir, "att_lg-longgop.mp4");
    execFileSync(FFMPEG!, [
      "-hide_banner", "-loglevel", "error", "-y",
      "-f", "lavfi", "-i", "color=c=red:s=160x120:r=25:d=2",
      "-f", "lavfi", "-i", "color=c=blue:s=160x120:r=25:d=2",
      "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=4",
      "-filter_complex", "[0:v][1:v]concat=n=2:v=1:a=0[v]", "-map", "[v]", "-map", "2:a",
      "-c:v", "libx264", "-x264-params", "keyint=1000:min-keyint=1000:scenecut=0", "-pix_fmt", "yuv420p", "-c:a", "aac", longGop,
    ]);
    gop1 = path.join(attDir, "att_g-talk.mp4");
    red = path.join(attDir, "att_red-red.mp4");
    blue = path.join(attDir, "att_blue-blue.mp4");
    execFileSync(FFMPEG!, ["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "testsrc=size=320x240:rate=25:duration=4", "-f", "lavfi", "-i", "sine=frequency=440:duration=4", "-shortest", "-c:v", "libx264", "-g", "1", "-pix_fmt", "yuv420p", "-c:a", "aac", gop1]);
    execFileSync(FFMPEG!, ["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "color=c=red:s=320x240:r=25:d=6", "-c:v", "libx264", "-pix_fmt", "yuv420p", red]);
    execFileSync(FFMPEG!, ["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "color=c=blue:s=320x240:r=25:d=6", "-c:v", "libx264", "-pix_fmt", "yuv420p", blue]);
  });

  const asset = (id: string, file: string, durationMs: number, hasAudio: boolean) => ({ id, kind: "video" as const, src: `/api/attachments/${path.basename(file)}`, name: id, durationMs, hasAudio, hasVideo: true });
  const resolver = (files: Record<string, string>) => (a: { id: string; kind: MediaProjectV2["timeline"]["assets"][number]["kind"]; hasAudio: boolean; hasVideo: boolean }) => ({ path: files[a.id]!, kind: a.kind, hasAudio: a.hasAudio, hasVideo: a.hasVideo });

  it("删字即剪 on one file exports losslessly (stream copy), exact on an all-keyframe source; the job dir is removed", async () => {
    const p = createDefaultMediaProject("lossless");
    p.timeline.assets.push(asset("ast_g", gopSilent, 4000, false));
    p.timeline.clips.push({ id: "clp_1", trackId: "trk_v1", assetId: "ast_g", startMs: 0, inMs: 0, outMs: 4000, gainDb: 0 });
    p.timeline.cuts.push({ id: "cut_1", assetId: "ast_g", startMs: 1000, endMs: 2000, reason: "text_delete" });
    const jobs = fs.mkdtempSync(path.join(root, "jobs-"));
    const out = await renderMediaTimeline(root, p, { ffmpegPath: FFMPEG, ffprobePath: FFPROBE, resolveAsset: resolver({ ast_g: gopSilent }), title: "无损", format: "mp4", docId: "doc_l", workDir: jobs });
    expect(out.mode).toBe("lossless");
    const info = await probeMediaFile(FFPROBE!, path.join(attDir, out.storedName), { inputRoots: [attDir] });
    expect(Math.abs(info.durationMs - 3000)).toBeLessThanOrEqual(50);
    expect(out.durationMs).toBe(3000);
    const codec = execFileSync(FFPROBE!, ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=codec_name", "-of", "csv=p=0", path.join(attDir, out.storedName)], { encoding: "utf8" }).trim();
    expect(codec).toBe("h264");
    expect(fs.readdirSync(jobs)).toEqual([]);
  }, 60_000);

  it("long GOP: a cut that starts between keyframes is re-encoded — first frame is the kept (blue) picture, real duration = project", async () => {
    const p = createDefaultMediaProject("longgop");
    p.timeline.assets.push(asset("ast_lg", longGop, 4000, true));
    p.timeline.clips.push({ id: "clp_1", trackId: "trk_v1", assetId: "ast_lg", startMs: 0, inMs: 2000, outMs: 3000, gainDb: 0 });
    const jobs = fs.mkdtempSync(path.join(root, "jobs-"));
    const out = await renderMediaTimeline(root, p, { ffmpegPath: FFMPEG, ffprobePath: FFPROBE, resolveAsset: resolver({ ast_lg: longGop }), title: "长GOP", format: "mp4", workDir: jobs });
    expect(out.mode).toBe("reencode");
    const file = path.join(attDir, out.storedName);
    const first = [...execFileSync(FFMPEG!, ["-hide_banner", "-loglevel", "error", "-i", file, "-frames:v", "1", "-vf", "scale=1:1", "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1"])];
    expect(first[2]!).toBeGreaterThan(first[0]!); // blue, not the red picture before the cut
    const info = await probeMediaFile(FFPROBE!, file, { inputRoots: [attDir] });
    expect(Math.abs(info.durationMs - 1000)).toBeLessThanOrEqual(50);
    expect(Math.abs(out.durationMs - info.durationMs)).toBeLessThanOrEqual(50);
    expect(fs.readdirSync(jobs)).toEqual([]);
  }, 60_000);

  it("cuts off the audio packet grid are not stream-copied (all-keyframe video, AAC audio)", async () => {
    const p = createDefaultMediaProject("aac");
    p.timeline.assets.push(asset("ast_g", gop1, 4000, true));
    p.timeline.clips.push({ id: "clp_1", trackId: "trk_v1", assetId: "ast_g", startMs: 0, inMs: 0, outMs: 4000, gainDb: 0 });
    p.timeline.cuts.push({ id: "cut_1", assetId: "ast_g", startMs: 1000, endMs: 2000, reason: "text_delete" });
    const jobs = fs.mkdtempSync(path.join(root, "jobs-"));
    const out = await renderMediaTimeline(root, p, { ffmpegPath: FFMPEG, ffprobePath: FFPROBE, resolveAsset: resolver({ ast_g: gop1 }), title: "音频", format: "mp4", workDir: jobs });
    expect(out.mode).toBe("reencode");
    const info = await probeMediaFile(FFPROBE!, path.join(attDir, out.storedName), { inputRoots: [attDir] });
    expect(Math.abs(info.durationMs - 3000)).toBeLessThanOrEqual(50);
  }, 60_000);

  it("every video track is composed by the shared priority rule: top track on top, the lower one shows through", async () => {
    const p = createDefaultMediaProject("tracks");
    p.timeline.tracks.splice(1, 0, { id: "trk_v2", kind: "video", name: "底层", muted: false, locked: false });
    p.timeline.assets.push(asset("ast_r", red, 6000, false), asset("ast_b", blue, 6000, false));
    p.timeline.clips.push(
      { id: "clp_top", trackId: "trk_v1", assetId: "ast_r", startMs: 2000, inMs: 0, outMs: 2000, gainDb: 0 },
      { id: "clp_low", trackId: "trk_v2", assetId: "ast_b", startMs: 0, inMs: 0, outMs: 6000, gainDb: 0 },
    );
    expect(computeEdl(p).durationMs).toBe(6000);
    const jobs = fs.mkdtempSync(path.join(root, "jobs-"));
    const out = await renderMediaTimeline(root, p, { ffmpegPath: FFMPEG, resolveAsset: resolver({ ast_r: red, ast_b: blue }), title: "多轨", format: "mp4", workDir: jobs });
    expect(out.mode).toBe("reencode");
    const file = path.join(attDir, out.storedName);
    const rgbAt = (sec: number) => [...execFileSync(FFMPEG!, ["-hide_banner", "-loglevel", "error", "-ss", String(sec), "-i", file, "-frames:v", "1", "-vf", "scale=1:1", "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1"])];
    const dominant = (rgb: number[]) => (rgb[0]! > rgb[2]! ? "red" : "blue");
    expect(dominant(rgbAt(1))).toBe("blue");
    expect(dominant(rgbAt(3))).toBe("red");
    expect(dominant(rgbAt(5))).toBe("blue");
    expect(fs.readdirSync(jobs)).toEqual([]);
  }, 60_000);

  it("legacy storyboard render: guarded runner, att_ artifact with provenance, scene animation compiled into the burn", async () => {
    const pngB64 = solidPng("0x2a80dc").toString("base64");
    const corrupt = Buffer.from("89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c489deadbeef", "hex").toString("base64");
    const jobs = fs.mkdtempSync(path.join(root, "jobs-"));
    const out = await renderStoryboardToMp4(root, {
      title: "旧分镜",
      width: 640,
      height: 360,
      fps: 24,
      docId: "doc_sb",
      workDir: jobs,
      scenes: [
        { id: "s1", durationSec: 1, imageBase64: `data:image/png;base64,${pngB64}`, animation: normalizeSceneAnimation({ layers: [{ id: "t", kind: "text", text: "开场", keyframes: [{ atMs: 0, x: 320, y: 180 }] }] }) },
        { id: "s2", durationSec: 1, bgColor: "#13293d" },
        // a corrupt image degrades to the colour card instead of hanging the job
        { id: "s3", durationSec: 1, bgColor: "#202020", imageBase64: `data:image/png;base64,${corrupt}` },
      ],
    });
    expect(out).toMatchObject({ ok: true, sceneCount: 3, durationSec: 3, width: 640, height: 360 });
    expect(out.filename).toMatch(/^att_[0-9a-f]+-.+\.mp4$/);
    expect(out.url).toBe(`/api/attachments/${encodeURIComponent(out.filename)}`);
    const reg = JSON.parse(fs.readFileSync(path.join(root, "export-artifacts.json"), "utf8")) as Record<string, { docId: string }>;
    expect(reg[out.filename]?.docId).toBe("doc_sb");
    expect(["burned", "skipped"]).toContain(out.animation);
    const info = await probeMediaFile(FFPROBE!, path.join(attDir, out.filename), { inputRoots: [attDir] });
    expect(Math.abs(info.durationMs - 3000)).toBeLessThanOrEqual(80);
    expect(fs.readdirSync(jobs)).toEqual([]);
  }, 60_000);
});
