import crypto from "node:crypto";
import fs from "node:fs";
import type { IncomingMessage } from "node:http";
import path from "node:path";
import type { Duplex } from "node:stream";
import type { P2pSyncCoordinator } from "../p2p/sync.ts";
import { checkApiBearerAuth, type RemoteAccessManager } from "./remote-access.ts";
import type { RemoteControlActionResult, RemoteControlManager, ScreenCaptureResult } from "./remote-control.ts";

const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
const MAX_INCOMING_MESSAGE_BYTES = 256 * 1024;
const BACKPRESSURE_LIMIT_BYTES = 256 * 1024;
const BACKPRESSURE_RETRY_MS = 100;

export const REMOTE_CONTROL_WS_PATH = "/api/remote-control/ws";

const BURST_DURATION_MS = 1_800;
const BURST_INTERVAL_MS = 90; // ~11 fps right after input or on connect
const ACTIVE_INTERVAL_MS = 280; // ~3.5 fps while screen is changing
const IDLE_INTERVAL_MS = 1_000; // ~1 fps check when screen is static (0 bytes sent if unchanged)
const KEEPALIVE_PING_MS = 20_000;

export interface RemoteControlWsTiming {
  burstDurationMs?: number;
  burstIntervalMs?: number;
  activeIntervalMs?: number;
  idleIntervalMs?: number;
  backpressureLimitBytes?: number;
}

export interface RemoteControlWsDeps {
  dataDir: string;
  remoteAccessMgr: RemoteAccessManager;
  remoteControlMgr: Pick<RemoteControlManager, "captureScreen" | "executeAction">;
  p2pSync: Pick<P2pSyncCoordinator, "getPeerRemoteControlScreenBuffer" | "sendPeerRemoteControlAction">;
  timing?: RemoteControlWsTiming;
}

interface WsClientConfig {
  target: "local" | "peer";
  friendId?: string;
  sessionId?: string;
  width: number;
  quality: number;
  display?: number;
  paused: boolean;
}

function encodeWsFrame(opcode: number, payload: Buffer): Buffer {
  const len = payload.length;
  let headerLen = 2;
  if (len >= 126 && len <= 65_535) {
    headerLen = 4;
  } else if (len > 65_535) {
    headerLen = 10;
  }
  const frame = Buffer.allocUnsafe(headerLen + len);
  frame[0] = 0x80 | (opcode & 0x0f);
  if (len < 126) {
    frame[1] = len;
  } else if (len <= 65_535) {
    frame[1] = 126;
    frame.writeUInt16BE(len, 2);
  } else {
    frame[1] = 127;
    frame.writeBigUInt64BE(BigInt(len), 2);
  }
  payload.copy(frame, headerLen);
  return frame;
}

function rejectUpgrade(socket: Duplex, status: number, statusText: string, message?: string): void {
  const body = message ? JSON.stringify({ ok: false, error: message }) : "";
  const headers = [
    `HTTP/1.1 ${status} ${statusText}`,
    "Connection: close",
    ...(body
      ? ["Content-Type: application/json; charset=utf-8", `Content-Length: ${Buffer.byteLength(body)}`]
      : ["Content-Length: 0"]),
    "",
    "",
  ].join("\r\n");
  try {
    socket.write(headers + body);
  } catch {
    // ignore write error on closing socket
  }
  try {
    socket.destroy();
  } catch {
    // ignore
  }
}

function clampWidth(raw: unknown, fallback: number): number {
  const n = typeof raw === "number" ? raw : typeof raw === "string" ? Number(raw) : NaN;
  if (!Number.isFinite(n) || n < 160) return fallback;
  return Math.min(2560, Math.round(n));
}

function clampQuality(raw: unknown, fallback: number): number {
  const n = typeof raw === "number" ? raw : typeof raw === "string" ? Number(raw) : NaN;
  if (!Number.isFinite(n)) return fallback;
  return Math.min(95, Math.max(25, Math.round(n)));
}

function parseDisplay(raw: unknown): number | undefined {
  const n = typeof raw === "number" ? raw : typeof raw === "string" ? Number(raw) : NaN;
  if (Number.isInteger(n) && n >= 1 && n <= 16) return n;
  return undefined;
}

function isLanAccessBlocked(req: IncomingMessage, dataDir: string): boolean {
  const remoteIp = req.socket?.remoteAddress ?? "";
  const isLoopback = remoteIp === "127.0.0.1" || remoteIp === "::1" || remoteIp === "::ffff:127.0.0.1";
  if (isLoopback) return false;
  try {
    const raw = fs.readFileSync(path.join(dataDir, "settings.json"), "utf8");
    const parsed = JSON.parse(raw) as { p2p?: { remoteAccess?: boolean } };
    return parsed.p2p?.remoteAccess === false;
  } catch {
    return false;
  }
}

class RemoteControlWsSession {
  private readonly socket: Duplex;
  private readonly deps: RemoteControlWsDeps;
  private readonly config: WsClientConfig;
  private readonly onCloseCallback: () => void;

  private readonly burstDurationMs: number;
  private readonly burstIntervalMs: number;
  private readonly activeIntervalMs: number;
  private readonly idleIntervalMs: number;
  private readonly backpressureLimitBytes: number;

  private closed = false;
  private rxBuf: Buffer = Buffer.alloc(0);
  private fragOpcode: number | null = null;
  private fragChunks: Buffer[] = [];
  private fragBytes = 0;

  private captureTimer: ReturnType<typeof setTimeout> | null = null;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private captureInFlight = false;
  private burstPending = false;
  private burstUntil = 0;
  private unchangedCount = 0;
  private lastSentBuffer: Buffer | null = null;
  private lastMetaKey = "";

  constructor(
    socket: Duplex,
    head: Buffer,
    deps: RemoteControlWsDeps,
    config: WsClientConfig,
    onCloseCallback: () => void,
  ) {
    this.socket = socket;
    this.deps = deps;
    this.config = config;
    this.onCloseCallback = onCloseCallback;

    this.burstDurationMs = deps.timing?.burstDurationMs ?? BURST_DURATION_MS;
    this.burstIntervalMs = deps.timing?.burstIntervalMs ?? BURST_INTERVAL_MS;
    this.activeIntervalMs = deps.timing?.activeIntervalMs ?? ACTIVE_INTERVAL_MS;
    this.idleIntervalMs = deps.timing?.idleIntervalMs ?? IDLE_INTERVAL_MS;
    this.backpressureLimitBytes = deps.timing?.backpressureLimitBytes ?? BACKPRESSURE_LIMIT_BYTES;

    this.burstUntil = Date.now() + this.burstDurationMs;

    const netSock = socket as unknown as {
      setNoDelay?: (noDelay?: boolean) => void;
      setKeepAlive?: (enable?: boolean, initialDelay?: number) => void;
    };
    netSock.setNoDelay?.(true);
    netSock.setKeepAlive?.(true, 10_000);

    socket.on("data", (chunk: Buffer) => this.onData(chunk));
    socket.on("close", () => this.cleanup());
    socket.on("end", () => this.cleanup());
    socket.on("error", () => this.cleanup());

    this.pingTimer = setInterval(() => {
      if (this.closed) return;
      this.sendRawFrame(0x9, Buffer.alloc(0));
    }, KEEPALIVE_PING_MS);
    this.pingTimer.unref?.();

    this.sendJson({
      type: "ready",
      target: this.config.target,
      ...(this.config.friendId ? { friendId: this.config.friendId } : {}),
      ...(this.config.sessionId ? { sessionId: this.config.sessionId } : {}),
      width: this.config.width,
      quality: this.config.quality,
      ...(this.config.display !== undefined ? { display: this.config.display } : {}),
      at: Date.now(),
    });

    if (head.length > 0) {
      this.onData(head);
    }

    if (!this.config.paused) {
      this.scheduleNextCapture(0);
    }
  }

  public getBufferedAmount(): number {
    return this.socket.writableLength ?? 0;
  }

  private sendRawFrame(opcode: number, payload: Buffer): boolean {
    if (this.closed || this.socket.destroyed || !this.socket.writable) {
      return false;
    }
    try {
      this.socket.write(encodeWsFrame(opcode, payload));
      return true;
    } catch {
      this.cleanup();
      return false;
    }
  }

  private sendJson(obj: unknown): void {
    this.sendRawFrame(0x1, Buffer.from(JSON.stringify(obj), "utf8"));
  }

  private sendBinary(buf: Buffer): void {
    this.sendRawFrame(0x2, buf);
  }

  public close(code = 1000, reason = ""): void {
    if (this.closed) return;
    const reasonBuf = reason ? Buffer.from(reason, "utf8").subarray(0, 123) : Buffer.alloc(0);
    const payload = Buffer.allocUnsafe(2 + reasonBuf.length);
    payload.writeUInt16BE(code, 0);
    reasonBuf.copy(payload, 2);
    this.sendRawFrame(0x8, payload);
    this.cleanup();
    try {
      this.socket.end();
    } catch {
      // ignore
    }
  }

  private cleanup(): void {
    if (this.closed) return;
    this.closed = true;
    if (this.captureTimer) {
      clearTimeout(this.captureTimer);
      this.captureTimer = null;
    }
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
    this.lastSentBuffer = null;
    this.rxBuf = Buffer.alloc(0);
    this.fragChunks = [];
    this.onCloseCallback();
  }

  private onData(chunk: Buffer): void {
    if (this.closed || chunk.length === 0) return;
    this.rxBuf = this.rxBuf.length === 0 ? chunk : Buffer.concat([this.rxBuf, chunk]);

    while (!this.closed && this.rxBuf.length >= 2) {
      const b0 = this.rxBuf[0]!;
      const b1 = this.rxBuf[1]!;
      const fin = (b0 & 0x80) !== 0;
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      let payloadLen = b1 & 0x7f;
      let offset = 2;

      if (payloadLen === 126) {
        if (this.rxBuf.length < offset + 2) return;
        payloadLen = this.rxBuf.readUInt16BE(offset);
        offset += 2;
      } else if (payloadLen === 127) {
        if (this.rxBuf.length < offset + 8) return;
        const bigLen = this.rxBuf.readBigUInt64BE(offset);
        if (bigLen > BigInt(MAX_INCOMING_MESSAGE_BYTES)) {
          this.close(1009, "Message too large");
          return;
        }
        payloadLen = Number(bigLen);
        offset += 8;
      }

      if (payloadLen > MAX_INCOMING_MESSAGE_BYTES) {
        this.close(1009, "Message too large");
        return;
      }

      const maskLen = masked ? 4 : 0;
      const totalFrameLen = offset + maskLen + payloadLen;
      if (this.rxBuf.length < totalFrameLen) return;

      let payload = Buffer.allocUnsafe(payloadLen);
      if (masked) {
        const maskKey = this.rxBuf.subarray(offset, offset + 4);
        const dataStart = offset + 4;
        for (let i = 0; i < payloadLen; i++) {
          payload[i] = this.rxBuf[dataStart + i]! ^ maskKey[i & 3]!;
        }
      } else {
        this.rxBuf.copy(payload, 0, offset, offset + payloadLen);
      }

      this.rxBuf = this.rxBuf.subarray(totalFrameLen);
      this.handleWsFrame(fin, opcode, payload);
    }
  }

  private handleWsFrame(fin: boolean, opcode: number, payload: Buffer): void {
    // Control frames
    if (opcode === 0x8) {
      this.close(1000);
      return;
    }
    if (opcode === 0x9) {
      this.sendRawFrame(0xa, payload);
      return;
    }
    if (opcode === 0xa) {
      return;
    }

    // Data frames (support fragmentation)
    if (opcode !== 0x0) {
      if (fin) {
        if (opcode === 0x1) {
          this.handleTextMessage(payload.toString("utf8"));
        }
      } else {
        this.fragOpcode = opcode;
        this.fragChunks = [payload];
        this.fragBytes = payload.length;
      }
      return;
    }

    // Continuation frame (opcode 0x0)
    if (this.fragOpcode === null) return;
    this.fragBytes += payload.length;
    if (this.fragBytes > MAX_INCOMING_MESSAGE_BYTES) {
      this.close(1009, "Message too large");
      return;
    }
    this.fragChunks.push(payload);
    if (fin) {
      const full = Buffer.concat(this.fragChunks, this.fragBytes);
      const op = this.fragOpcode;
      this.fragOpcode = null;
      this.fragChunks = [];
      this.fragBytes = 0;
      if (op === 0x1) {
        this.handleTextMessage(full.toString("utf8"));
      }
    }
  }

  private handleTextMessage(raw: string): void {
    let msg: Record<string, unknown>;
    try {
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return;
      msg = parsed as Record<string, unknown>;
    } catch {
      this.sendJson({ type: "ack", ok: false, error: "invalid_json", message: "消息不是有效的 JSON" });
      return;
    }

    const msgType = typeof msg.type === "string" ? msg.type.trim() : "";

    if (msgType === "ping") {
      this.sendJson({ type: "pong", ...(msg.ts !== undefined ? { ts: msg.ts } : {}), serverAt: Date.now() });
      return;
    }

    if (msgType === "config") {
      this.handleConfigMessage(msg);
      return;
    }

    if (msgType === "pause") {
      this.handleConfigMessage({ ...msg, paused: true });
      return;
    }

    if (msgType === "resume") {
      this.handleConfigMessage({ ...msg, paused: false });
      return;
    }

    if (msgType === "action") {
      void this.handleActionMessage(msg);
      return;
    }
  }

  private handleConfigMessage(msg: Record<string, unknown>): void {
    let visualChanged = false;
    if (msg.width !== undefined) {
      const nextWidth = clampWidth(msg.width, this.config.width);
      if (nextWidth !== this.config.width) {
        this.config.width = nextWidth;
        visualChanged = true;
      }
    }
    if (msg.quality !== undefined) {
      const nextQuality = clampQuality(msg.quality, this.config.quality);
      if (nextQuality !== this.config.quality) {
        this.config.quality = nextQuality;
        visualChanged = true;
      }
    }
    if (msg.display !== undefined) {
      const nextDisplay = parseDisplay(msg.display);
      if (nextDisplay !== this.config.display) {
        this.config.display = nextDisplay;
        visualChanged = true;
      }
    }
    const wasPaused = this.config.paused;
    if (typeof msg.paused === "boolean") {
      this.config.paused = msg.paused;
    }

    if (visualChanged) {
      this.lastSentBuffer = null;
      this.unchangedCount = 0;
    }

    if (this.config.paused) {
      if (this.captureTimer) {
        clearTimeout(this.captureTimer);
        this.captureTimer = null;
      }
    } else if (wasPaused || visualChanged) {
      this.triggerBurstCapture(0);
    }

    if (msg.id !== undefined) {
      this.sendJson({
        type: "ack",
        id: msg.id,
        ok: true,
        width: this.config.width,
        quality: this.config.quality,
        paused: this.config.paused,
      });
    }
  }

  private async handleActionMessage(msg: Record<string, unknown>): Promise<void> {
    const id = msg.id;
    const rawPayload =
      msg.payload && typeof msg.payload === "object" && !Array.isArray(msg.payload)
        ? (msg.payload as Record<string, unknown>)
        : msg;

    // Immediately switch to burst mode so the response frame arrives fast
    this.burstUntil = Date.now() + this.burstDurationMs;
    this.unchangedCount = 0;

    let result: RemoteControlActionResult;
    try {
      if (this.config.target === "local") {
        if (!this.deps.remoteAccessMgr.isRemoteControlEnabled()) {
          result = {
            ok: false,
            status: 403,
            error: "remote_control_disabled",
            message: "远程控制开关已关闭",
          };
        } else {
          result = await this.deps.remoteControlMgr.executeAction(rawPayload);
        }
      } else {
        const peerRes = await this.deps.p2pSync.sendPeerRemoteControlAction(this.config.friendId!, {
          ...rawPayload,
          sessionId: this.config.sessionId,
        });
        result = {
          ok: peerRes.ok === true,
          status: typeof peerRes.statusCode === "number" ? peerRes.statusCode : undefined,
          action: typeof peerRes.action === "string" ? peerRes.action : undefined,
          detail: typeof peerRes.detail === "string" ? peerRes.detail : undefined,
          error: typeof peerRes.error === "string" ? peerRes.error : undefined,
          message: typeof peerRes.message === "string" ? peerRes.message : undefined,
        };
      }
    } catch (err) {
      result = {
        ok: false,
        status: 500,
        error: "action_failed",
        message: err instanceof Error ? err.message : String(err),
      };
    }

    if (this.closed) return;

    if (id !== undefined || !result.ok) {
      this.sendJson({
        type: "ack",
        ...(id !== undefined ? { id } : {}),
        ok: result.ok,
        ...(result.error ? { error: result.error } : {}),
        ...(result.message ? { message: result.message } : {}),
      });
    }

    if (!this.config.paused) {
      this.triggerBurstCapture(15);
    }
  }

  private triggerBurstCapture(delayMs: number): void {
    if (this.closed || this.config.paused) return;
    this.burstUntil = Math.max(this.burstUntil, Date.now() + this.burstDurationMs);
    this.unchangedCount = 0;
    if (this.captureInFlight) {
      this.burstPending = true;
      return;
    }
    this.scheduleNextCapture(delayMs);
  }

  private scheduleNextCapture(delayMs: number): void {
    if (this.closed || this.config.paused) return;
    if (this.captureTimer) {
      clearTimeout(this.captureTimer);
      this.captureTimer = null;
    }
    this.captureTimer = setTimeout(() => {
      this.captureTimer = null;
      void this.captureAndSendTick();
    }, Math.max(0, delayMs));
    this.captureTimer.unref?.();
  }

  private async captureAndSendTick(): Promise<void> {
    if (this.closed || this.config.paused || this.captureInFlight) return;

    // Backpressure guard: skip capturing/sending if the TCP send queue is backed up
    if (this.getBufferedAmount() > this.backpressureLimitBytes) {
      this.scheduleNextCapture(BACKPRESSURE_RETRY_MS);
      return;
    }

    this.captureInFlight = true;
    this.burstPending = false;
    const tickStart = Date.now();

    try {
      let frame:
        | {
            ok: true;
            buffer: Buffer;
            width: number;
            height: number;
            displayWidth?: number;
            displayHeight?: number;
          }
        | {
            ok: false;
            fatal: boolean;
            error: string;
            message?: string;
          };

      if (this.config.target === "local") {
        if (!this.deps.remoteAccessMgr.isRemoteControlEnabled()) {
          frame = {
            ok: false,
            fatal: true,
            error: "remote_control_disabled",
            message: "远程控制开关已关闭",
          };
        } else {
          try {
            const shot: ScreenCaptureResult = await this.deps.remoteControlMgr.captureScreen({
              display: this.config.display,
              maxWidth: this.config.width,
              quality: this.config.quality,
            });
            frame = {
              ok: true,
              buffer: shot.buffer,
              width: shot.width,
              height: shot.height,
              displayWidth: shot.displayWidth,
              displayHeight: shot.displayHeight,
            };
          } catch (err) {
            frame = {
              ok: false,
              fatal: false,
              error: "screen_capture_failed",
              message: err instanceof Error ? err.message : String(err),
            };
          }
        }
      } else {
        const peerRes = await this.deps.p2pSync.getPeerRemoteControlScreenBuffer(this.config.friendId!, {
          sessionId: this.config.sessionId!,
          display: this.config.display,
          width: this.config.width,
          quality: this.config.quality,
        });
        if (peerRes.ok) {
          frame = {
            ok: true,
            buffer: peerRes.buffer,
            width: peerRes.width,
            height: peerRes.height,
            displayWidth: peerRes.displayWidth,
            displayHeight: peerRes.displayHeight,
          };
        } else {
          const fatal = peerRes.statusCode === 403 || peerRes.statusCode === 404;
          frame = {
            ok: false,
            fatal,
            error: peerRes.error,
            message: peerRes.message,
          };
        }
      }

      if (this.closed) return;

      if (!frame.ok) {
        this.sendJson({
          type: "error",
          error: frame.error,
          ...(frame.message ? { message: frame.message } : {}),
          fatal: frame.fatal,
        });
        if (frame.fatal) {
          this.close(4003, frame.error);
          return;
        }
        this.scheduleNextCapture(this.idleIntervalMs);
        return;
      }

      // Re-check backpressure after async capture completes
      if (this.getBufferedAmount() > this.backpressureLimitBytes) {
        this.scheduleNextCapture(BACKPRESSURE_RETRY_MS);
        return;
      }

      // Fast identical-frame skip (zero bandwidth when idle)
      const isIdentical =
        this.lastSentBuffer !== null &&
        this.lastSentBuffer.length === frame.buffer.length &&
        this.lastSentBuffer.equals(frame.buffer);

      if (isIdentical) {
        this.unchangedCount += 1;
      } else {
        this.unchangedCount = 0;
        this.lastSentBuffer = frame.buffer;

        const metaKey = `${frame.width}x${frame.height}:${frame.displayWidth ?? 0}x${frame.displayHeight ?? 0}`;
        if (metaKey !== this.lastMetaKey && (frame.width > 0 || frame.height > 0)) {
          this.lastMetaKey = metaKey;
          this.sendJson({
            type: "meta",
            width: frame.width,
            height: frame.height,
            ...(frame.displayWidth !== undefined ? { displayWidth: frame.displayWidth } : {}),
            ...(frame.displayHeight !== undefined ? { displayHeight: frame.displayHeight } : {}),
          });
        }

        // Send raw binary JPEG frame (zero Base64, zero JSON wrapping)
        this.sendBinary(frame.buffer);
      }

      // Adaptive pacing: Burst (~11fps) -> Active (~3.5fps) -> Idle (~1fps check, 0 bytes sent)
      const now = Date.now();
      const elapsed = now - tickStart;
      let targetInterval: number;
      if (this.burstPending) {
        targetInterval = 15;
      } else if (now < this.burstUntil) {
        targetInterval = this.burstIntervalMs;
      } else if (this.unchangedCount >= 2) {
        targetInterval = this.idleIntervalMs;
      } else {
        targetInterval = this.activeIntervalMs;
      }

      const nextDelay = this.burstPending ? 15 : Math.max(10, targetInterval - elapsed);
      this.scheduleNextCapture(nextDelay);
    } finally {
      this.captureInFlight = false;
    }
  }
}

export class RemoteControlWsHub {
  private readonly deps: RemoteControlWsDeps;
  private readonly sessions = new Set<RemoteControlWsSession>();

  constructor(deps: RemoteControlWsDeps) {
    this.deps = deps;
  }

  public get activeSessionCount(): number {
    return this.sessions.size;
  }

  public handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): boolean {
    const url = new URL(req.url || "/", "http://127.0.0.1");
    if (url.pathname !== REMOTE_CONTROL_WS_PATH) {
      return false;
    }

    const upgradeHeader = String(req.headers.upgrade || "").toLowerCase();
    const wsKey = typeof req.headers["sec-websocket-key"] === "string" ? req.headers["sec-websocket-key"].trim() : "";
    if (upgradeHeader !== "websocket" || !wsKey) {
      rejectUpgrade(socket, 400, "Bad Request", "invalid_websocket_upgrade");
      return true;
    }

    if (isLanAccessBlocked(req, this.deps.dataDir)) {
      rejectUpgrade(socket, 403, "Forbidden", "lan_remote_access_disabled");
      return true;
    }

    const authCheck = checkApiBearerAuth(req, url, this.deps.remoteAccessMgr.getConfig());
    if (!authCheck.allowed) {
      rejectUpgrade(socket, authCheck.status ?? 401, "Unauthorized", authCheck.error ?? "unauthorized");
      return true;
    }

    const rawTarget = (url.searchParams.get("target") || "local").trim().toLowerCase();
    if (rawTarget !== "local" && rawTarget !== "peer") {
      rejectUpgrade(socket, 400, "Bad Request", "invalid_target");
      return true;
    }

    const target: "local" | "peer" = rawTarget;
    let friendId: string | undefined;
    let sessionId: string | undefined;

    if (target === "local") {
      if (!this.deps.remoteAccessMgr.isRemoteControlEnabled()) {
        rejectUpgrade(socket, 403, "Forbidden", "remote_control_disabled");
        return true;
      }
    } else {
      friendId = url.searchParams.get("friendId")?.trim() || "";
      sessionId = url.searchParams.get("sessionId")?.trim() || "";
      if (!friendId || !sessionId) {
        rejectUpgrade(socket, 400, "Bad Request", "missing_peer_params");
        return true;
      }
    }

    const defaultWidth = target === "peer" ? 960 : 1280;
    const width = clampWidth(url.searchParams.get("width"), defaultWidth);
    const quality = clampQuality(url.searchParams.get("quality"), 65);
    const display = parseDisplay(url.searchParams.get("display"));
    const paused = url.searchParams.get("paused") === "1" || url.searchParams.get("paused") === "true";

    const acceptKey = crypto.createHash("sha1").update(wsKey + WS_GUID).digest("base64");
    const responseHeaders = [
      "HTTP/1.1 101 Switching Protocols",
      "Upgrade: websocket",
      "Connection: Upgrade",
      `Sec-WebSocket-Accept: ${acceptKey}`,
      "",
      "",
    ].join("\r\n");

    try {
      socket.write(responseHeaders);
    } catch {
      try {
        socket.destroy();
      } catch {
        // ignore
      }
      return true;
    }

    const session = new RemoteControlWsSession(
      socket,
      head,
      this.deps,
      {
        target,
        friendId,
        sessionId,
        width,
        quality,
        display,
        paused,
      },
      () => {
        this.sessions.delete(session);
      },
    );
    this.sessions.add(session);
    return true;
  }

  public closeAll(): void {
    for (const session of Array.from(this.sessions)) {
      session.close(1001, "Server shutting down");
    }
    this.sessions.clear();
  }
}
