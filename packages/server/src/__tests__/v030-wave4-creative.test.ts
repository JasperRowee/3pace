import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type RunningThreePaceServer, startThreePaceServer } from "../index.ts";
import {
  type GenerateStoryboardFrameResult,
  type MediaDirectorCapabilities,
  type RenderStoryboardResult,
  resetMediaCapabilitiesCache,
  resolveFfmpegBinary,
} from "../runtime/media-director.ts";

async function api<T>(
  baseUrl: string,
  route: string,
  init?: RequestInit,
): Promise<{ status: number; body: T; headers: Headers }> {
  const res = await fetch(`${baseUrl}${route}`, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      ...(init?.headers ?? {}),
    },
  });
  const body = (await res.json()) as T;
  return { status: res.status, body, headers: res.headers };
}

/** Build a valid minimal RGB PNG buffer (width x height) without external deps. */
function makeSolidPngBase64(width: number, height: number, r: number, g: number, b: number): string {
  const crcTable = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    crcTable[n] = c >>> 0;
  }
  const crc32 = (buf: Buffer): number => {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i += 1) {
      c = crcTable[(c ^ buf[i]!) & 0xff]! ^ (c >>> 8);
    }
    return (c ^ 0xffffffff) >>> 0;
  };
  const makeChunk = (type: string, data: Buffer): Buffer => {
    const typeBuf = Buffer.from(type, "ascii");
    const lenBuf = Buffer.alloc(4);
    lenBuf.writeUInt32BE(data.length, 0);
    const crcBuf = Buffer.alloc(4);
    crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
    return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
  };

  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // color type: Truecolor RGB
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const rowSize = 1 + width * 3;
  const raw = Buffer.alloc(rowSize * height);
  for (let y = 0; y < height; y += 1) {
    const rowOffset = y * rowSize;
    raw[rowOffset] = 0; // filter: None
    for (let x = 0; x < width; x += 1) {
      const px = rowOffset + 1 + x * 3;
      raw[px] = (r + x * 3) & 0xff;
      raw[px + 1] = (g + y * 3) & 0xff;
      raw[px + 2] = b & 0xff;
    }
  }
  const idat = zlib.deflateSync(raw);
  const png = Buffer.concat([
    signature,
    makeChunk("IHDR", ihdr),
    makeChunk("IDAT", idat),
    makeChunk("IEND", Buffer.alloc(0)),
  ]);
  return `data:image/png;base64,${png.toString("base64")}`;
}

describe("3pace v0.3.0 Wave 4A — FFmpeg Media & Video Director Backend", () => {
  let dataDir: string;
  let srv: RunningThreePaceServer;

  const prevTestMode = process.env.THREE_PACE_TEST_MODE;
  const prevDisableAutoResume = process.env.THREE_PACE_DISABLE_AUTO_RESUME;

  beforeAll(async () => {
    process.env.THREE_PACE_TEST_MODE = "1";
    process.env.THREE_PACE_DISABLE_AUTO_RESUME = "1";
    resetMediaCapabilitiesCache();

    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "3pace-wave4-media-"));
    srv = await startThreePaceServer({ port: 0, host: "127.0.0.1", dataDir });
  });

  afterAll(async () => {
    await srv.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
    if (prevTestMode === undefined) delete process.env.THREE_PACE_TEST_MODE;
    else process.env.THREE_PACE_TEST_MODE = prevTestMode;
    if (prevDisableAutoResume === undefined) delete process.env.THREE_PACE_DISABLE_AUTO_RESUME;
    else process.env.THREE_PACE_DISABLE_AUTO_RESUME = prevDisableAutoResume;
  });

  it("1. GET /api/media/capabilities detects real FFmpeg encoders and AI provider flags", async () => {
    const bin = resolveFfmpegBinary();
    expect(bin).toBeTruthy();

    const { status, body } = await api<{ ok: boolean } & MediaDirectorCapabilities>(
      srv.baseUrl,
      "/api/media/capabilities",
    );
    expect(status).toBe(200);
    expect(body.ok).toBe(true);
    expect(body.ffmpegAvailable).toBe(true);
    expect(typeof body.ffmpegPath).toBe("string");
    expect(body.ffmpegPath!.length).toBeGreaterThan(0);
    expect(body.hardwareEncoder === "h264_videotoolbox" || body.softwareEncoder === "libx264").toBe(true);
    expect(body.providers).toEqual({
      openaiImage: Boolean(process.env.OPENAI_API_KEY?.trim()),
      geminiImage: Boolean(process.env.GEMINI_API_KEY?.trim()),
      localConceptRenderer: true,
    });
  });

  it("2. POST /api/media/generate-frame returns deterministic high-res concept SVG data URLs", async () => {
    const bad = await api<{ ok: boolean; error: string }>(srv.baseUrl, "/api/media/generate-frame", {
      method: "POST",
      body: JSON.stringify({ prompt: "   " }),
    });
    expect(bad.status).toBe(400);
    expect(bad.body.ok).toBe(false);

    const res = await api<GenerateStoryboardFrameResult>(srv.baseUrl, "/api/media/generate-frame", {
      method: "POST",
      body: JSON.stringify({
        prompt: "Wide establishing shot of Neo-Tokyo rain & neon rooftop <Scene 1>",
        style: "cyberpunk",
        aspect: "16:9",
        characterName: "Kira",
      }),
    });
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
    expect(res.body.mimeType).toBe("image/svg+xml");
    expect(res.body.provider).toBe("local-concept-svg");
    expect(res.body.width).toBe(1280);
    expect(res.body.height).toBe(720);
    expect(res.body.style).toBe("cyberpunk");
    expect(res.body.aspect).toBe("16:9");
    expect(res.body.dataUrl.startsWith("data:image/svg+xml;base64,")).toBe(true);
    expect(res.body.imageDataUrl).toBe(res.body.dataUrl);
    expect(res.body.imageUrl).toBe(res.body.dataUrl);

    const decodedSvg = Buffer.from(
      res.body.dataUrl.slice("data:image/svg+xml;base64,".length),
      "base64",
    ).toString("utf8");
    expect(decodedSvg).toContain("<svg");
    expect(decodedSvg).toContain("CYBERPUNK");
    expect(decodedSvg).toContain("CHAR: Kira");
    expect(decodedSvg).toContain("16:9");
    // XML escaping check
    expect(decodedSvg).toContain("&amp;");
    expect(decodedSvg).toContain("&lt;Scene 1&gt;");

    // Portrait 9:16 check
    const vertical = await api<GenerateStoryboardFrameResult>(srv.baseUrl, "/api/media/generate-frame", {
      method: "POST",
      body: JSON.stringify({
        prompt: "Cherry blossoms drifting across a sunlit shrine stairway",
        style: "anime",
        aspect: "9:16",
      }),
    });
    expect(vertical.status).toBe(200);
    expect(vertical.body.width).toBe(720);
    expect(vertical.body.height).toBe(1280);
    expect(vertical.body.dataUrl.startsWith("data:image/svg+xml;base64,")).toBe(true);
  });

  it("3. POST /api/media/render-video renders 2 storyboard scenes to real MP4 & serves with video/mp4 + Accept-Ranges", async () => {
    // Reject empty scenes
    const emptyRes = await api<{ ok: boolean; error: string }>(srv.baseUrl, "/api/media/render-video", {
      method: "POST",
      body: JSON.stringify({ title: "Empty", scenes: [] }),
    });
    expect(emptyRes.status).toBe(400);
    expect(emptyRes.body.ok).toBe(false);

    // Generate an SVG concept frame to verify SVG gracefully falls back to bgColor lavfi clip
    const frameRes = await api<GenerateStoryboardFrameResult>(srv.baseUrl, "/api/media/generate-frame", {
      method: "POST",
      body: JSON.stringify({
        prompt: "Opening shot over misty mountains at dawn",
        style: "cinematic",
        aspect: "16:9",
      }),
    });
    expect(frameRes.status).toBe(200);

    // Also provide a real PNG image for scene 2 to exercise the raster image-to-clip FFmpeg path
    const pngDataUri = makeSolidPngBase64(160, 90, 42, 128, 220);

    const renderRes = await api<RenderStoryboardResult>(srv.baseUrl, "/api/media/render-video", {
      method: "POST",
      body: JSON.stringify({
        title: "Wave4 Creative Trailer",
        width: 641, // odd width should clamp cleanly to even 640
        height: 361, // odd height should clamp cleanly to even 360
        fps: 24,
        scenes: [
          {
            id: "sc-1",
            title: "Act I - Dawn",
            subtitle: "Misty horizon",
            durationSec: 1,
            bgColor: "#13293d",
            imageBase64: frameRes.body.dataUrl, // SVG -> clean lavfi fallback
          },
          {
            id: "sc-2",
            title: "Act II - Takeoff",
            subtitle: "Blue sky frame",
            durationSec: 1,
            bgColor: "#1e293b",
            imageBase64: pngDataUri, // real PNG -> FFmpeg scale+pad clip
          },
        ],
      }),
    });

    expect(renderRes.status).toBe(200);
    expect(renderRes.body.ok).toBe(true);
    expect(renderRes.body.sceneCount).toBe(2);
    expect(renderRes.body.durationSec).toBe(2);
    expect(renderRes.body.width).toBe(640);
    expect(renderRes.body.height).toBe(360);
    expect(renderRes.body.filename.endsWith(".mp4")).toBe(true);
    expect(renderRes.body.url).toBe(`/api/attachments/${encodeURIComponent(renderRes.body.filename)}`);
    expect(renderRes.body.bytes).toBeGreaterThan(2000);
    expect(["h264_videotoolbox", "libx264", "mpeg4"]).toContain(renderRes.body.encoder);

    // Fetch full MP4 via /api/attachments/<filename>
    const videoRes = await fetch(`${srv.baseUrl}${renderRes.body.url}`);
    expect(videoRes.status).toBe(200);
    expect(videoRes.headers.get("content-type")).toBe("video/mp4");
    expect(videoRes.headers.get("accept-ranges")).toBe("bytes");

    const mp4Buf = Buffer.from(await videoRes.arrayBuffer());
    expect(mp4Buf.length).toBe(renderRes.body.bytes);
    // ISO BMFF / MP4 magic box "ftyp" at offset 4..8
    expect(mp4Buf.subarray(4, 8).toString("ascii")).toBe("ftyp");

    // Verify HTTP Range request (206 Partial Content) for HTML5 video seeking
    const rangeRes = await fetch(`${srv.baseUrl}${renderRes.body.url}`, {
      headers: { Range: "bytes=0-63" },
    });
    expect(rangeRes.status).toBe(206);
    expect(rangeRes.headers.get("content-type")).toBe("video/mp4");
    expect(rangeRes.headers.get("accept-ranges")).toBe("bytes");
    expect(rangeRes.headers.get("content-range")).toBe(`bytes 0-63/${renderRes.body.bytes}`);
    const chunkBuf = Buffer.from(await rangeRes.arrayBuffer());
    expect(chunkBuf.length).toBe(64);
    expect(chunkBuf.subarray(4, 8).toString("ascii")).toBe("ftyp");
  }, 30_000);
});
