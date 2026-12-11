import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ThreePaceStore } from "../db.ts";
import { registerP2pAndMiniAppRoutes } from "../routes-p2p-miniapp.ts";
import { RemoteAccessManager } from "../runtime/remote-access.ts";
import {
  RemoteControlManager,
  type RemoteControlActionResult,
  type ScreenCaptureResult,
} from "../runtime/remote-control.ts";
import { REMOTE_CONTROL_WS_PATH, RemoteControlWsHub } from "../runtime/remote-control-ws.ts";

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop();
    try {
      await fn?.();
    } catch {
      // ignore
    }
  }
});

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

async function startWsTestServer(opts: {
  remoteControlEnabled: boolean;
  captureImpl: (options?: { display?: number; scale?: number; maxWidth?: number; quality?: number }) => Promise<ScreenCaptureResult>;
  actionImpl: (body: Record<string, unknown>) => Promise<RemoteControlActionResult>;
  peerScreenImpl?: (
    friendId: string,
    o: { sessionId: string; width?: number; scale?: number; display?: number; quality?: number },
  ) => Promise<
    | { ok: true; buffer: Buffer; mime: string; width: number; height: number; displayWidth?: number; displayHeight?: number; capturedAt: number }
    | { ok: false; statusCode?: number; error: string; message?: string }
  >;
  peerActionImpl?: (friendId: string, body: Record<string, unknown>) => Promise<Record<string, unknown>>;
}) {
  const dir = makeTempDir("3pace-rc-ws-");
  let port = 0;
  const remoteAccessMgr = new RemoteAccessManager(dir, () => port, { autoStart: false });
  remoteAccessMgr.updateConfig({ remoteControlEnabled: opts.remoteControlEnabled });

  const hub = new RemoteControlWsHub({
    dataDir: dir,
    remoteAccessMgr,
    remoteControlMgr: {
      captureScreen: opts.captureImpl,
      executeAction: opts.actionImpl,
    },
    p2pSync: {
      getPeerRemoteControlScreenBuffer:
        opts.peerScreenImpl ??
        (async () => ({ ok: false, statusCode: 404, error: "not_implemented" })),
      sendPeerRemoteControlAction:
        opts.peerActionImpl ?? (async () => ({ ok: false, error: "not_implemented" })),
    },
    timing: {
      burstDurationMs: 120,
      burstIntervalMs: 30,
      activeIntervalMs: 60,
      idleIntervalMs: 180,
    },
  });

  const server = http.createServer((_req, res) => {
    res.writeHead(404);
    res.end();
  });
  server.on("upgrade", (req, socket, head) => {
    if (!hub.handleUpgrade(req, socket, head)) {
      socket.destroy();
    }
  });

  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      port = (server.address() as AddressInfo).port;
      resolve();
    });
  });

  cleanups.push(async () => {
    hub.closeAll();
    remoteAccessMgr.stop();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  return { port, hub, remoteAccessMgr, pairToken: remoteAccessMgr.getConfig().pairToken };
}

function waitForCondition(predicate: () => boolean, timeoutMs = 2_000): Promise<void> {
  return new Promise((resolve, reject) => {
    const start = Date.now();
    const timer = setInterval(() => {
      if (predicate()) {
        clearInterval(timer);
        resolve();
      } else if (Date.now() - start > timeoutMs) {
        clearInterval(timer);
        reject(new Error("Timed out waiting for condition"));
      }
    }, 10);
  });
}

describe("Remote Control WebSocket stream, input channel & binary fast-path", () => {
  it("rejects local WS upgrade with 403 when remote control is disabled", async () => {
    const { port } = await startWsTestServer({
      remoteControlEnabled: false,
      captureImpl: async () => ({
        buffer: Buffer.from([0xff, 0xd8, 0xff, 0xd9]),
        mime: "image/jpeg",
        width: 1280,
        height: 720,
        capturedAt: Date.now(),
      }),
      actionImpl: async () => ({ ok: true }),
    });

    const status = await new Promise<number>((resolve, reject) => {
      const req = http.request({
        hostname: "127.0.0.1",
        port,
        path: `${REMOTE_CONTROL_WS_PATH}?target=local`,
        headers: {
          Connection: "Upgrade",
          Upgrade: "websocket",
          "Sec-WebSocket-Key": Buffer.from("1234567890123456").toString("base64"),
          "Sec-WebSocket-Version": "13",
        },
      });
      req.on("response", (res) => resolve(res.statusCode ?? 0));
      req.on("error", reject);
      req.end();
    });
    expect(status).toBe(403);
  });

  it("enforces pairToken auth for proxied/external WS upgrades", async () => {
    const { port, pairToken } = await startWsTestServer({
      remoteControlEnabled: true,
      captureImpl: async () => ({
        buffer: Buffer.from([0xff, 0xd8, 0x01, 0xd9]),
        mime: "image/jpeg",
        width: 1280,
        height: 720,
        capturedAt: Date.now(),
      }),
      actionImpl: async () => ({ ok: true }),
    });

    // Without token + X-Forwarded-For -> 401
    const unauthStatus = await new Promise<number>((resolve, reject) => {
      const req = http.request({
        hostname: "127.0.0.1",
        port,
        path: `${REMOTE_CONTROL_WS_PATH}?target=local`,
        headers: {
          "X-Forwarded-For": "203.0.113.10",
          Connection: "Upgrade",
          Upgrade: "websocket",
          "Sec-WebSocket-Key": Buffer.from("1234567890123456").toString("base64"),
          "Sec-WebSocket-Version": "13",
        },
      });
      req.on("response", (res) => resolve(res.statusCode ?? 0));
      req.on("error", reject);
      req.end();
    });
    expect(unauthStatus).toBe(401);

    // With valid ?token= + X-Forwarded-For -> 101 Switching Protocols
    const upgraded = await new Promise<boolean>((resolve, reject) => {
      const req = http.request({
        hostname: "127.0.0.1",
        port,
        path: `${REMOTE_CONTROL_WS_PATH}?target=local&token=${encodeURIComponent(pairToken)}`,
        headers: {
          "X-Forwarded-For": "203.0.113.10",
          Connection: "Upgrade",
          Upgrade: "websocket",
          "Sec-WebSocket-Key": Buffer.from("1234567890123456").toString("base64"),
          "Sec-WebSocket-Version": "13",
        },
      });
      req.on("upgrade", (_res, socket) => {
        socket.destroy();
        resolve(true);
      });
      req.on("response", () => resolve(false));
      req.on("error", reject);
      req.end();
    });
    expect(upgraded).toBe(true);
  });

  it("streams raw binary JPEG frames, skips identical idle frames, handles fast input actions & config updates", async () => {
    let frameSeq = 1;
    let currentFrameBuf = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x01, 0xff, 0xd9]);
    const captureCalls: Array<{ maxWidth?: number; quality?: number }> = [];
    const actionCalls: Array<Record<string, unknown>> = [];

    const { port } = await startWsTestServer({
      remoteControlEnabled: true,
      captureImpl: async (options) => {
        captureCalls.push({ maxWidth: options?.maxWidth, quality: options?.quality });
        return {
          buffer: currentFrameBuf,
          mime: "image/jpeg",
          width: options?.maxWidth ?? 1280,
          height: 720,
          displayWidth: 1440,
          displayHeight: 900,
          capturedAt: Date.now(),
        };
      },
      actionImpl: async (body) => {
        actionCalls.push(body);
        frameSeq += 1;
        // Simulate screen changing immediately after action
        currentFrameBuf = Buffer.from([0xff, 0xd8, 0xff, 0xe0, frameSeq & 0xff, 0xff, 0xd9]);
        return { ok: true, action: String(body.action ?? "") };
      },
    });

    const jsonMsgs: Array<Record<string, unknown>> = [];
    const binaryFrames: Buffer[] = [];

    const ws = new WebSocket(`ws://127.0.0.1:${port}${REMOTE_CONTROL_WS_PATH}?target=local&width=1280&quality=65`);
    ws.binaryType = "arraybuffer";
    cleanups.push(() => {
      try {
        ws.close();
      } catch {
        // ignore
      }
    });

    ws.addEventListener("message", (evt) => {
      if (typeof evt.data === "string") {
        jsonMsgs.push(JSON.parse(evt.data) as Record<string, unknown>);
      } else if (evt.data instanceof ArrayBuffer) {
        binaryFrames.push(Buffer.from(evt.data));
      }
    });

    // Wait for initial ready + meta + first binary JPEG frame
    await waitForCondition(() => binaryFrames.length >= 1 && jsonMsgs.some((m) => m.type === "ready"));
    expect(jsonMsgs.find((m) => m.type === "ready")).toMatchObject({
      type: "ready",
      target: "local",
      width: 1280,
      quality: 65,
    });
    expect(jsonMsgs.find((m) => m.type === "meta")).toMatchObject({
      type: "meta",
      width: 1280,
      height: 720,
      displayWidth: 1440,
      displayHeight: 900,
    });
    expect(binaryFrames[0]!.equals(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x01, 0xff, 0xd9]))).toBe(true);

    // Wait for several capture ticks while frame is identical -> should NOT send duplicate binary frames!
    await waitForCondition(() => captureCalls.length >= 3);
    expect(binaryFrames.length).toBe(1);

    // Send a click action over WS -> executes immediately, acks with id, triggers burst capture of changed frame
    ws.send(
      JSON.stringify({
        type: "action",
        id: "act_1",
        payload: { action: "click", x: 0.42, y: 0.68, button: "left" },
      }),
    );

    await waitForCondition(
      () => jsonMsgs.some((m) => m.type === "ack" && m.id === "act_1") && binaryFrames.length >= 2,
    );
    expect(actionCalls[0]).toMatchObject({ action: "click", x: 0.42, y: 0.68, button: "left" });
    expect(jsonMsgs.find((m) => m.type === "ack" && m.id === "act_1")).toMatchObject({
      type: "ack",
      id: "act_1",
      ok: true,
    });
    expect(binaryFrames[1]![4]).toBe(2);

    // Send config update (mobile width=960, quality=55)
    ws.send(JSON.stringify({ type: "config", id: "cfg_1", width: 960, quality: 55 }));
    await waitForCondition(
      () =>
        jsonMsgs.some((m) => m.type === "ack" && m.id === "cfg_1") &&
        captureCalls.some((c) => c.maxWidth === 960 && c.quality === 55),
    );

    // Send ping -> expect pong
    ws.send(JSON.stringify({ type: "ping", ts: 987654 }));
    await waitForCondition(() => jsonMsgs.some((m) => m.type === "pong" && m.ts === 987654));
  });

  it("streams peer P2P frames over WS and forwards actions with sessionId", async () => {
    const peerActions: Array<{ friendId: string; body: Record<string, unknown> }> = [];
    const jpegA = Buffer.from([0xff, 0xd8, 0xaa, 0xbb, 0xff, 0xd9]);

    const { port } = await startWsTestServer({
      remoteControlEnabled: false, // peer target does NOT require local remoteControlEnabled
      captureImpl: async () => {
        throw new Error("should not call local capture for peer target");
      },
      actionImpl: async () => {
        throw new Error("should not call local action for peer target");
      },
      peerScreenImpl: async (friendId, o) => {
        expect(friendId).toBe("fr_demo");
        expect(o.sessionId).toBe("rc_sess_1");
        return {
          ok: true,
          buffer: jpegA,
          mime: "image/jpeg",
          width: 960,
          height: 540,
          capturedAt: Date.now(),
        };
      },
      peerActionImpl: async (friendId, body) => {
        peerActions.push({ friendId, body });
        return { ok: true, action: body.action };
      },
    });

    const binaryFrames: Buffer[] = [];
    const jsonMsgs: Array<Record<string, unknown>> = [];
    const ws = new WebSocket(
      `ws://127.0.0.1:${port}${REMOTE_CONTROL_WS_PATH}?target=peer&friendId=fr_demo&sessionId=rc_sess_1`,
    );
    ws.binaryType = "arraybuffer";
    cleanups.push(() => {
      try {
        ws.close();
      } catch {
        // ignore
      }
    });

    ws.addEventListener("message", (evt) => {
      if (typeof evt.data === "string") {
        jsonMsgs.push(JSON.parse(evt.data) as Record<string, unknown>);
      } else if (evt.data instanceof ArrayBuffer) {
        binaryFrames.push(Buffer.from(evt.data));
      }
    });

    await waitForCondition(() => binaryFrames.length >= 1);
    expect(binaryFrames[0]!.equals(jpegA)).toBe(true);

    ws.send(JSON.stringify({ type: "action", id: "p1", payload: { action: "move", x: 0.25, y: 0.75 } }));
    await waitForCondition(() => jsonMsgs.some((m) => m.type === "ack" && m.id === "p1"));
    expect(peerActions[0]).toEqual({
      friendId: "fr_demo",
      body: { action: "move", x: 0.25, y: 0.75, sessionId: "rc_sess_1" },
    });
  });

  it("supports ?format=binary on GET /api/remote-control/peers/:friendId/screen while keeping JSON default", async () => {
    const dir = makeTempDir("3pace-rc-peer-bin-");
    const store = new ThreePaceStore(dir);
    cleanups.push(() => store.close());
    const p2pRoutes = registerP2pAndMiniAppRoutes(null, { store });

    const sampleBuf = Buffer.from([0xff, 0xd8, 0x11, 0x22, 0x33, 0xff, 0xd9]);
    vi.spyOn(p2pRoutes.sync, "getPeerRemoteControlScreen").mockResolvedValue({
      ok: true,
      mimeType: "image/jpeg",
      base64: sampleBuf.toString("base64"),
      width: 960,
      height: 600,
      displayWidth: 1440,
      displayHeight: 900,
      capturedAt: 1700000000000,
    });

    // Default JSON (backwards compatible)
    const jsonRes = await p2pRoutes.handleGet(
      "/api/remote-control/peers/fr_test/screen",
      new URLSearchParams({ sessionId: "s1", width: "960" }),
    );
    expect(jsonRes.handled).toBe(true);
    expect(jsonRes.binaryBuffer).toBeUndefined();
    expect((jsonRes.payload as Record<string, unknown>).ok).toBe(true);
    expect((jsonRes.payload as Record<string, unknown>).base64).toBe(sampleBuf.toString("base64"));

    // Binary fast-path
    const binRes = await p2pRoutes.handleGet(
      "/api/remote-control/peers/fr_test/screen",
      new URLSearchParams({ sessionId: "s1", width: "960", format: "binary" }),
    );
    expect(binRes.handled).toBe(true);
    expect(binRes.status).toBe(200);
    expect(binRes.contentType).toBe("image/jpeg");
    expect(binRes.binaryBuffer?.equals(sampleBuf)).toBe(true);
    expect(binRes.headers?.["X-Image-Width"]).toBe("960");
    expect(binRes.headers?.["X-Image-Height"]).toBe("600");
  });

  it("coalesces concurrent captureScreen calls in RemoteControlManager", async () => {
    if (process.platform !== "darwin") return;
    const mgr = new RemoteControlManager();
    const fakeShot: ScreenCaptureResult = {
      buffer: Buffer.from([0xff, 0xd8, 0xff, 0xd9]),
      mime: "image/jpeg",
      width: 1280,
      height: 720,
      capturedAt: Date.now(),
    };
    let calls = 0;
    const spy = vi
      .spyOn(mgr as unknown as { performCaptureScreen: () => Promise<ScreenCaptureResult> }, "performCaptureScreen")
      .mockImplementation(async () => {
        calls += 1;
        await new Promise((r) => setTimeout(r, 40));
        return fakeShot;
      });

    const [r1, r2, r3] = await Promise.all([
      mgr.captureScreen({ maxWidth: 1280, quality: 65 }),
      mgr.captureScreen({ maxWidth: 1280, quality: 65 }),
      mgr.captureScreen({ maxWidth: 1280, quality: 65 }),
    ]);

    expect(calls).toBe(1);
    expect(r1).toBe(fakeShot);
    expect(r2).toBe(fakeShot);
    expect(r3).toBe(fakeShot);
    spy.mockRestore();
  });
});
