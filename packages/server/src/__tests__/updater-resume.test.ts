import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  buildDownloadUrlCandidates,
  checkForUpdates,
  getDownloadState,
  resetDownloadState,
  runInstallerDownloadTask,
  saveUpdaterConfig,
  setUpdaterEventBroadcaster,
  startInstallerDownload,
  type ReleaseManifest,
  type UpdaterStatusEvent,
} from "../runtime/updater.ts";

function sha256Hex(buf: Buffer): string {
  return createHash("sha256").update(buf).digest("hex").toLowerCase();
}

function parseRangeStart(rangeHeader: string | undefined): number | null {
  if (!rangeHeader) return null;
  const match = /^bytes=(\d+)-(\d*)$/i.exec(rangeHeader.trim());
  if (!match?.[1]) return null;
  const start = Number.parseInt(match[1], 10);
  return Number.isFinite(start) && start >= 0 ? start : null;
}

async function startServer(
  handler: http.RequestListener,
): Promise<{ server: http.Server; baseUrl: string }> {
  const server = http.createServer(handler);
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const addr = server.address() as AddressInfo;
  return { server, baseUrl: `http://127.0.0.1:${addr.port}` };
}

async function closeServer(server: http.Server | null): Promise<void> {
  if (!server) return;
  await new Promise<void>((resolve) => {
    server.close(() => resolve());
  });
}

async function waitForTerminalPhase(timeoutMs = 10_000): Promise<ReturnType<typeof getDownloadState>> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const state = getDownloadState();
    if (state.phase === "ready" || state.phase === "error") {
      return state;
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  return getDownloadState();
}

describe("updater resumable installer downloads", () => {
  let tmpDir: string;
  let activeServer: http.Server | null = null;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "3pace-updater-resume-"));
    resetDownloadState();
    setUpdaterEventBroadcaster(null);
  });

  afterEach(async () => {
    setUpdaterEventBroadcaster(null);
    resetDownloadState();
    await closeServer(activeServer);
    activeServer = null;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("automatically resumes via HTTP Range/206 across two mid-body socket drops and verifies SHA-256", async () => {
    const payload = randomBytes(256 * 1024); // 256 KB
    const expectedSha256 = sha256Hex(payload);
    const seenRanges: Array<string | undefined> = [];
    let requestCount = 0;

    const { server, baseUrl } = await startServer((req, res) => {
      requestCount += 1;
      const rangeHeader = req.headers.range;
      seenRanges.push(rangeHeader);

      const start = parseRangeStart(rangeHeader) ?? 0;
      const end = payload.length - 1;
      const slice = payload.subarray(start);

      if (rangeHeader) {
        res.writeHead(206, {
          "Content-Type": "application/octet-stream",
          "Accept-Ranges": "bytes",
          "Content-Range": `bytes ${start}-${end}/${payload.length}`,
          "Content-Length": String(slice.length),
        });
      } else {
        res.writeHead(200, {
          "Content-Type": "application/octet-stream",
          "Accept-Ranges": "bytes",
          "Content-Length": String(payload.length),
        });
      }

      if (requestCount === 1) {
        // Send ~64 KB then abruptly destroy TCP socket
        const cut = Math.min(64 * 1024, slice.length);
        res.write(slice.subarray(0, cut), () => {
          req.socket.destroy();
        });
        return;
      }

      if (requestCount === 2) {
        // Send up to ~128 KB total (another ~64 KB) then destroy TCP socket
        const targetOffset = 128 * 1024;
        const cut = Math.max(16 * 1024, Math.min(targetOffset - start, slice.length));
        res.write(slice.subarray(0, cut), () => {
          req.socket.destroy();
        });
        return;
      }

      // 3rd request: deliver remaining bytes cleanly
      res.end(slice);
    });
    activeServer = server;

    const events: UpdaterStatusEvent[] = [];
    setUpdaterEventBroadcaster((ev) => events.push(ev));

    const filePath = path.join(tmpDir, "downloads", "3pace-test.dmg");
    const release: ReleaseManifest = {
      version: "9.9.9",
      downloadUrl: `${baseUrl}/3pace-test.dmg`,
      assetName: "3pace-test.dmg",
      assetSize: payload.length,
      sha256: expectedSha256,
    };

    await runInstallerDownloadTask(release, filePath, false, {
      retryBackoffMs: [20, 20, 20],
      connectTimeoutMs: 5_000,
      idleTimeoutMs: 5_000,
    });

    const state = getDownloadState();
    expect(requestCount).toBe(3);
    expect(seenRanges[0]).toBeUndefined();
    expect(seenRanges[1]).toMatch(/^bytes=\d+-$/);
    expect(seenRanges[2]).toMatch(/^bytes=\d+-$/);

    const rangeStart2 = parseRangeStart(seenRanges[1])!;
    const rangeStart3 = parseRangeStart(seenRanges[2])!;
    expect(rangeStart2).toBeGreaterThan(0);
    expect(rangeStart3).toBeGreaterThan(rangeStart2);

    expect(state.phase).toBe("ready");
    expect(state.filePath).toBe(filePath);
    expect(state.downloadedBytes).toBe(payload.length);
    expect(state.totalBytes).toBe(payload.length);
    expect(state.percent).toBe(100);
    expect(state.sha256).toBe(expectedSha256);
    expect(state.sha256Verified).toBe(true);
    expect(state.error).toBeUndefined();

    expect(fs.existsSync(filePath)).toBe(true);
    expect(fs.existsSync(`${filePath}.part`)).toBe(false);
    const written = fs.readFileSync(filePath);
    expect(Buffer.compare(written, payload)).toBe(0);

    // Ensure progress broadcasts stayed monotonic (never reset backwards)
    const downloadingPercents = events
      .filter((e) => e.phase === "downloading" && typeof e.percent === "number")
      .map((e) => e.percent!);
    for (let i = 1; i < downloadingPercents.length; i++) {
      expect(downloadingPercents[i]!).toBeGreaterThanOrEqual(downloadingPercents[i - 1]!);
    }
  });

  it("rejects SHA-256 mismatch, deletes .part, and never writes final installer", async () => {
    const payload = randomBytes(128 * 1024);
    const wrongSha256 = "0".repeat(64);

    const { server, baseUrl } = await startServer((_req, res) => {
      res.writeHead(200, {
        "Content-Type": "application/octet-stream",
        "Accept-Ranges": "bytes",
        "Content-Length": String(payload.length),
      });
      res.end(payload);
    });
    activeServer = server;

    const filePath = path.join(tmpDir, "downloads", "3pace-bad.dmg");
    const release: ReleaseManifest = {
      version: "9.9.9",
      downloadUrl: `${baseUrl}/3pace-bad.dmg`,
      assetName: "3pace-bad.dmg",
      assetSize: payload.length,
      sha256: wrongSha256,
    };

    await runInstallerDownloadTask(release, filePath, false, {
      retryBackoffMs: [10],
    });

    const state = getDownloadState();
    expect(state.phase).toBe("error");
    expect(state.sha256Verified).toBe(false);
    expect(state.sha256).toBe(sha256Hex(payload));
    expect(state.error).toContain("SHA-256");
    expect(fs.existsSync(filePath)).toBe(false);
    expect(fs.existsSync(`${filePath}.part`)).toBe(false);
  });

  it("preserves existing .part in startInstallerDownload and resumes cleanly to ready", async () => {
    const payload = randomBytes(192 * 1024);
    const expectedSha256 = sha256Hex(payload);
    const preDownloadedBytes = 64 * 1024;
    const seenDownloadRanges: Array<string | undefined> = [];

    const { server, baseUrl } = await startServer((req, res) => {
      if (req.url === "/manifest.json") {
        const manifest = {
          version: "9.9.8",
          downloadUrl: `${baseUrl}/3pace-resume.dmg`,
          assetName: "3pace-resume.dmg",
          assetSize: payload.length,
          sha256: expectedSha256,
        };
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify(manifest));
        return;
      }

      if (req.url === "/3pace-resume.dmg") {
        const rangeHeader = req.headers.range;
        seenDownloadRanges.push(rangeHeader);
        const start = parseRangeStart(rangeHeader) ?? 0;
        const slice = payload.subarray(start);
        if (rangeHeader) {
          res.writeHead(206, {
            "Content-Type": "application/octet-stream",
            "Accept-Ranges": "bytes",
            "Content-Range": `bytes ${start}-${payload.length - 1}/${payload.length}`,
            "Content-Length": String(slice.length),
          });
        } else {
          res.writeHead(200, {
            "Content-Type": "application/octet-stream",
            "Accept-Ranges": "bytes",
            "Content-Length": String(payload.length),
          });
        }
        res.end(slice);
        return;
      }

      res.writeHead(404);
      res.end();
    });
    activeServer = server;

    saveUpdaterConfig({ updateUrl: `${baseUrl}/manifest.json` }, tmpDir);
    const check = await checkForUpdates(tmpDir);
    expect(check.ok).toBe(true);

    const downloadsDir = path.join(tmpDir, "updates", "downloads");
    fs.mkdirSync(downloadsDir, { recursive: true });
    const filePath = path.join(downloadsDir, "3pace-resume.dmg");
    const partPath = `${filePath}.part`;
    fs.writeFileSync(partPath, payload.subarray(0, preDownloadedBytes));

    const initialState = await startInstallerDownload({
      autoOpen: false,
      baseDir: tmpDir,
      downloadOptions: { retryBackoffMs: [10] },
    });
    expect(initialState.phase).toBe("downloading");
    expect(initialState.downloadedBytes).toBe(preDownloadedBytes);
    expect(initialState.percent).toBeGreaterThan(0);

    const finalState = await waitForTerminalPhase();
    expect(finalState.phase).toBe("ready");
    expect(finalState.sha256Verified).toBe(true);
    expect(seenDownloadRanges).toEqual([`bytes=${preDownloadedBytes}-`]);
    expect(Buffer.compare(fs.readFileSync(filePath), payload)).toBe(0);
  });

  it("aborts a stalled stream after idleTimeoutMs and completes on retry", async () => {
    const payload = randomBytes(128 * 1024);
    const expectedSha256 = sha256Hex(payload);
    let requestCount = 0;

    const { server, baseUrl } = await startServer((req, res) => {
      requestCount += 1;
      const start = parseRangeStart(req.headers.range) ?? 0;
      const slice = payload.subarray(start);

      if (requestCount === 1) {
        res.writeHead(200, {
          "Content-Type": "application/octet-stream",
          "Accept-Ranges": "bytes",
          "Content-Length": String(payload.length),
        });
        // Write first 32 KB then hang forever without closing
        res.write(slice.subarray(0, 32 * 1024));
        return;
      }

      res.writeHead(206, {
        "Content-Type": "application/octet-stream",
        "Accept-Ranges": "bytes",
        "Content-Range": `bytes ${start}-${payload.length - 1}/${payload.length}`,
        "Content-Length": String(slice.length),
      });
      res.end(slice);
    });
    activeServer = server;

    const filePath = path.join(tmpDir, "downloads", "3pace-stall.dmg");
    await runInstallerDownloadTask(
      {
        version: "9.9.9",
        downloadUrl: `${baseUrl}/3pace-stall.dmg`,
        assetName: "3pace-stall.dmg",
        assetSize: payload.length,
        sha256: expectedSha256,
      },
      filePath,
      false,
      {
        connectTimeoutMs: 2_000,
        idleTimeoutMs: 250,
        retryBackoffMs: [20, 20],
      },
    );

    const state = getDownloadState();
    expect(requestCount).toBe(2);
    expect(state.phase).toBe("ready");
    expect(state.sha256Verified).toBe(true);
    expect(Buffer.compare(fs.readFileSync(filePath), payload)).toBe(0);
  });

  it("handles 416 Range Not Satisfiable when .part already contains the complete file", async () => {
    const payload = randomBytes(64 * 1024);
    const expectedSha256 = sha256Hex(payload);

    const { server, baseUrl } = await startServer((_req, res) => {
      res.writeHead(416, {
        "Content-Range": `bytes */${payload.length}`,
      });
      res.end();
    });
    activeServer = server;

    const filePath = path.join(tmpDir, "downloads", "3pace-complete.dmg");
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(`${filePath}.part`, payload);

    await runInstallerDownloadTask(
      {
        version: "9.9.9",
        downloadUrl: `${baseUrl}/3pace-complete.dmg`,
        assetName: "3pace-complete.dmg",
        assetSize: payload.length,
        sha256: expectedSha256,
      },
      filePath,
      false,
      { retryBackoffMs: [10] },
    );

    const state = getDownloadState();
    expect(state.phase).toBe("ready");
    expect(state.sha256Verified).toBe(true);
    expect(fs.existsSync(filePath)).toBe(true);
    expect(fs.existsSync(`${filePath}.part`)).toBe(false);
    expect(Buffer.compare(fs.readFileSync(filePath), payload)).toBe(0);
  });

  it("builds GitHub mirror fallback candidates only for github.com URLs", () => {
    const ghUrl = "https://github.com/JasperRowee/3pace/releases/download/v1.0.0/3pace.dmg";
    expect(buildDownloadUrlCandidates(ghUrl)).toEqual([
      ghUrl,
      `https://gh-proxy.com/${ghUrl}`,
      `https://mirror.ghproxy.com/${ghUrl}`,
    ]);

    const localUrl = "http://127.0.0.1:8080/3pace.dmg";
    expect(buildDownloadUrlCandidates(localUrl)).toEqual([localUrl]);
  });
});
