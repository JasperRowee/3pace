import crypto from "node:crypto";
import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import type { ThreePaceStore } from "../db.ts";
import {
  classifyRequestOrigin,
  isLoopbackIp,
  loadRemoteAccessConfig,
  type RemoteAccessConfig,
} from "../runtime/remote-access.ts";
import { transcribeAudio } from "../runtime/voice.ts";
import {
  ALLOWED_VOICE_SAMPLE_RATES,
  MAX_VOICE_FRAME_BYTES,
  MAX_VOICE_UTTERANCE_BYTES,
  VoiceStreamSession,
  createVoiceTranscriberAdapter,
  isAllowedVoiceSampleRate,
  serializeVoiceStreamEvent,
  type VoiceStreamEvent,
  type VoiceTranscriberAdapter,
} from "../runtime/voice-stream.ts";

export const VOICE_STREAM_PATH = "/api/voice/stream";
export const MAX_CONCURRENT_VOICE_SESSIONS = 8;

export interface VoiceStreamRouteResult {
  handled: boolean;
  status?: number;
  payload?: unknown;
}

export interface VoiceStreamRouteCtx {
  store: ThreePaceStore;
  searchParams?: URLSearchParams;
  req?: IncomingMessage;
  adapter?: VoiceTranscriberAdapter;
  remoteAccessConfig?: RemoteAccessConfig;
}

export interface VoiceStreamUpgradeOptions {
  remoteAccessConfig?: RemoteAccessConfig;
}

const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
const HTTP_SESSION_IDLE_TTL_MS = 5 * 60_000;
const MAX_WS_PAYLOAD_BYTES = MAX_VOICE_FRAME_BYTES;
const MAX_WS_RECV_BUFFER_BYTES = MAX_WS_PAYLOAD_BYTES + 64;
const ALLOWED_LOCAL_ORIGIN_RE = /^http:\/\/(?:localhost|127\.0\.0\.1)(?::\d{1,5})?$/i;

function hasProxyForwardHeaders(req: IncomingMessage): boolean {
  const headers = req.headers ?? {};
  const check = (v: string | string[] | undefined): boolean =>
    Array.isArray(v) ? v.some((s) => s.trim().length > 0) : typeof v === "string" && v.trim().length > 0;
  return (
    check(headers["cf-connecting-ip"]) ||
    check(headers["x-forwarded-for"]) ||
    check(headers["x-real-ip"]) ||
    check(headers["tailscale-user-login"])
  );
}

function loadRemoteAccessConfigSafe(baseDir?: string): RemoteAccessConfig | null {
  try {
    return baseDir ? loadRemoteAccessConfig(baseDir) : loadRemoteAccessConfig();
  } catch {
    return null;
  }
}

export function isAllowedVoiceWsOrigin(
  originHeader: string | undefined,
  opts?: { remoteAddress?: string; viaProxy?: boolean },
): boolean {
  if (originHeader === undefined) {
    return Boolean(opts?.remoteAddress && isLoopbackIp(opts.remoteAddress) && !opts.viaProxy);
  }
  const trimmed = originHeader.trim();
  if (!trimmed) return false;
  if (trimmed === "threepace-app://localhost") return true;
  if (!ALLOWED_LOCAL_ORIGIN_RE.test(trimmed)) return false;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:") return false;
    if (parsed.hostname !== "localhost" && parsed.hostname !== "127.0.0.1") return false;
    if (parsed.pathname !== "/" || parsed.search || parsed.hash || parsed.username || parsed.password) {
      return false;
    }
    if (parsed.port) {
      const portNum = Number(parsed.port);
      if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) return false;
    }
    return true;
  } catch {
    return false;
  }
}

function authorizeVoiceRequest(
  req: IncomingMessage | undefined,
  url: URL,
  remoteAccessConfig?: RemoteAccessConfig,
  baseDir?: string,
): { ok: true } | { ok: false; status: number; reason: string; error: string } {
  if (!req) {
    return { ok: false, status: 401, reason: "Unauthorized", error: "unauthorized" };
  }
  const rawOrigin = Array.isArray(req.headers?.origin) ? req.headers.origin[0] : req.headers?.origin;
  const remoteAddress = req.socket?.remoteAddress;
  const viaProxy = hasProxyForwardHeaders(req);

  if (!isAllowedVoiceWsOrigin(rawOrigin, { remoteAddress, viaProxy })) {
    return { ok: false, status: 403, reason: "Forbidden", error: "origin_not_allowed" };
  }

  if (isLoopbackIp(remoteAddress ?? "") && !viaProxy) {
    return { ok: true };
  }

  const cfg = remoteAccessConfig ?? loadRemoteAccessConfigSafe(baseDir);
  if (cfg && classifyRequestOrigin(req, url, cfg) === "paired") {
    return { ok: true };
  }

  return { ok: false, status: 401, reason: "Unauthorized", error: "unauthorized" };
}

type AdapterFactory = (opts?: { language?: string }) => VoiceTranscriberAdapter;

const defaultAdapterFactory: AdapterFactory = (opts) =>
  createVoiceTranscriberAdapter(transcribeAudio, { language: opts?.language });

let activeAdapterFactory: AdapterFactory = defaultAdapterFactory;

/** Test hook to inject a deterministic transcriber adapter without hitting OS speech binaries. */
export function setVoiceStreamAdapterFactoryForTest(factory: AdapterFactory | null): void {
  activeAdapterFactory = factory ?? defaultAdapterFactory;
}

interface HttpVoiceSessionRecord {
  session: VoiceStreamSession;
  events: Array<Record<string, unknown>>;
  sampleRate: number;
  lastAccessAt: number;
}

const httpSessions = new Map<string, HttpVoiceSessionRecord>();
const activeWsCleanups = new Set<() => void>();

function totalActiveVoiceSessions(): number {
  return httpSessions.size + activeWsCleanups.size;
}

function pruneIdleHttpSessions(nowMs = Date.now()): void {
  for (const [id, rec] of httpSessions.entries()) {
    if (nowMs - rec.lastAccessAt > HTTP_SESSION_IDLE_TTL_MS) {
      rec.session.dispose();
      httpSessions.delete(id);
    }
  }
}

export function disposeAllVoiceStreamSessions(): void {
  for (const rec of httpSessions.values()) {
    rec.session.dispose();
  }
  httpSessions.clear();
  for (const cleanup of Array.from(activeWsCleanups)) {
    cleanup();
  }
  activeWsCleanups.clear();
}

function decodePcm16FromBody(body: Record<string, unknown>): { pcm16: Int16Array | null; tooLarge?: boolean } {
  if (typeof body.pcm16Base64 === "string" && body.pcm16Base64.trim().length > 0) {
    const trimmed = body.pcm16Base64.trim();
    const maxBase64Chars = Math.ceil(MAX_VOICE_FRAME_BYTES / 3) * 4 + 4;
    if (trimmed.length > maxBase64Chars) {
      return { pcm16: null, tooLarge: true };
    }
    const raw = Buffer.from(trimmed, "base64");
    if (raw.byteLength > MAX_VOICE_FRAME_BYTES) {
      return { pcm16: null, tooLarge: true };
    }
    const samples = Math.floor(raw.byteLength / 2);
    const out = new Int16Array(samples);
    for (let i = 0; i < samples; i++) {
      out[i] = raw.readInt16LE(i * 2);
    }
    return { pcm16: out };
  }
  if (Array.isArray(body.pcm16)) {
    if (body.pcm16.length * 2 > MAX_VOICE_FRAME_BYTES) {
      return { pcm16: null, tooLarge: true };
    }
    const out = new Int16Array(body.pcm16.length);
    for (let i = 0; i < body.pcm16.length; i++) {
      const v = Number(body.pcm16[i]);
      out[i] = Number.isFinite(v) ? Math.max(-32768, Math.min(32767, Math.trunc(v))) : 0;
    }
    return { pcm16: out };
  }
  return { pcm16: null };
}

export async function handleVoiceStreamRoute(
  method: string,
  pathname: string,
  body: unknown,
  ctx: VoiceStreamRouteCtx,
): Promise<VoiceStreamRouteResult | null> {
  if (pathname !== VOICE_STREAM_PATH) return null;

  if (method !== "POST") {
    return {
      handled: true,
      status: 405,
      payload: { ok: false, error: "method_not_allowed" },
    };
  }

  const reqUrl = new URL(
    ctx.req?.url || (ctx.searchParams ? `${pathname}?${ctx.searchParams.toString()}` : pathname),
    "http://127.0.0.1",
  );
  const auth = authorizeVoiceRequest(ctx.req, reqUrl, ctx.remoteAccessConfig, ctx.store?.dataDir);
  if (!auth.ok) {
    return {
      handled: true,
      status: auth.status,
      payload: { ok: false, error: auth.error },
    };
  }

  const payload = body && typeof body === "object" ? (body as Record<string, unknown>) : {};
  const sessionId = typeof payload.sessionId === "string" ? payload.sessionId.trim() : "";
  if (!sessionId) {
    return {
      handled: true,
      status: 400,
      payload: { ok: false, error: "missing_session_id" },
    };
  }

  pruneIdleHttpSessions();

  const action = typeof payload.action === "string" ? payload.action.trim().toLowerCase() : "chunk";
  let sampleRate = 16000;
  if (payload.sampleRate !== undefined) {
    if (typeof payload.sampleRate !== "number" || !isAllowedVoiceSampleRate(payload.sampleRate)) {
      return {
        handled: true,
        status: 400,
        payload: {
          ok: false,
          error: "invalid_sample_rate",
          allowedSampleRates: Array.from(ALLOWED_VOICE_SAMPLE_RATES),
        },
      };
    }
    sampleRate = payload.sampleRate;
  }
  const language = typeof payload.language === "string" ? payload.language.trim() || undefined : undefined;

  if (action === "close") {
    const existing = httpSessions.get(sessionId);
    const drained = existing ? existing.events.splice(0, existing.events.length) : [];
    if (existing) {
      existing.session.dispose();
      httpSessions.delete(sessionId);
    }
    return {
      handled: true,
      status: 200,
      payload: { ok: true, sessionId, closed: true, events: drained },
    };
  }

  let rec = httpSessions.get(sessionId);
  if (!rec) {
    if (totalActiveVoiceSessions() >= MAX_CONCURRENT_VOICE_SESSIONS) {
      return {
        handled: true,
        status: 429,
        payload: { ok: false, error: "too_many_voice_sessions" },
      };
    }
    const adapter = ctx.adapter ?? activeAdapterFactory({ language });
    const session = new VoiceStreamSession({
      adapter,
      sampleRate,
      maxFrameBytes: MAX_VOICE_FRAME_BYTES,
      maxUtteranceBytes: MAX_VOICE_UTTERANCE_BYTES,
      ...(typeof payload.minSpeechMs === "number" ? { minSpeechMs: payload.minSpeechMs } : {}),
      ...(typeof payload.silenceEndpointMs === "number" ? { silenceEndpointMs: payload.silenceEndpointMs } : {}),
      ...(typeof payload.partialIntervalMs === "number" ? { partialIntervalMs: payload.partialIntervalMs } : {}),
    });
    const events: Array<Record<string, unknown>> = [];
    session.on("event", (ev: VoiceStreamEvent) => {
      events.push(serializeVoiceStreamEvent(ev));
    });
    rec = { session, events, sampleRate, lastAccessAt: Date.now() };
    httpSessions.set(sessionId, rec);
  }
  rec.lastAccessAt = Date.now();

  if (action === "interrupt") {
    const reason = typeof payload.reason === "string" ? payload.reason : "user";
    rec.session.interrupt(reason);
    const drained = rec.events.splice(0, rec.events.length);
    return {
      handled: true,
      status: 200,
      payload: { ok: true, sessionId, events: drained },
    };
  }

  if (action === "flush" || action === "end") {
    const flushed = await rec.session.flush(Date.now());
    const drained = rec.events.splice(0, rec.events.length);
    return {
      handled: true,
      status: 200,
      payload: { ok: true, sessionId, flushed: flushed.flushed, utteranceId: flushed.utteranceId, events: drained },
    };
  }

  const decoded = decodePcm16FromBody(payload);
  if (decoded.tooLarge) {
    return {
      handled: true,
      status: 413,
      payload: { ok: false, error: "frame_too_large" },
    };
  }
  if (!decoded.pcm16) {
    return {
      handled: true,
      status: 400,
      payload: { ok: false, error: "missing_pcm16_chunk" },
    };
  }

  const timestampMs =
    typeof payload.timestampMs === "number" && Number.isFinite(payload.timestampMs)
      ? payload.timestampMs
      : Date.now();
  rec.session.pushFrame({ pcm16: decoded.pcm16, sampleRate, timestampMs });
  // Yield one tick so fast/resolved transcriber promises flush into events
  await new Promise<void>((resolve) => setImmediate(resolve));

  const drained = rec.events.splice(0, rec.events.length);
  return {
    handled: true,
    status: 200,
    payload: { ok: true, sessionId, events: drained },
  };
}

function rejectUpgrade(socket: Duplex, status: number, reason: string, code: string): void {
  const body = JSON.stringify({ ok: false, error: code });
  const resp = [
    `HTTP/1.1 ${status} ${reason}`,
    "Content-Type: application/json; charset=utf-8",
    `Content-Length: ${Buffer.byteLength(body)}`,
    "Connection: close",
    "",
    body,
  ].join("\r\n");
  try {
    socket.write(resp);
  } catch {
    // ignore write failure
  }
  try {
    socket.destroy();
  } catch {
    // ignore destroy failure
  }
}

function encodeWsFrame(opcode: number, payload: Buffer): Buffer {
  const len = payload.byteLength;
  let header: Buffer;
  if (len < 126) {
    header = Buffer.allocUnsafe(2);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = len;
  } else if (len < 65536) {
    header = Buffer.allocUnsafe(4);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.allocUnsafe(10);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([header, payload]);
}

function sendWsText(socket: Duplex, text: string): void {
  if (socket.destroyed || !socket.writable) return;
  try {
    socket.write(encodeWsFrame(0x1, Buffer.from(text, "utf8")));
  } catch {
    // ignore broken pipe
  }
}

function sendWsClose(socket: Duplex, code = 1000, reason = ""): void {
  if (socket.destroyed || !socket.writable) return;
  const reasonBuf = Buffer.from(reason, "utf8");
  const payload = Buffer.allocUnsafe(2 + reasonBuf.byteLength);
  payload.writeUInt16BE(code, 0);
  reasonBuf.copy(payload, 2);
  try {
    socket.write(encodeWsFrame(0x8, payload));
  } catch {
    // ignore
  }
  try {
    socket.end();
  } catch {
    // ignore
  }
}

function bufferToInt16Array(buf: Buffer): Int16Array {
  const samples = Math.floor(buf.byteLength / 2);
  const out = new Int16Array(samples);
  for (let i = 0; i < samples; i++) {
    out[i] = buf.readInt16LE(i * 2);
  }
  return out;
}

export function handleVoiceStreamUpgrade(
  req: IncomingMessage,
  socket: Duplex,
  head: Buffer,
  opts?: VoiceStreamUpgradeOptions,
): boolean {
  const url = new URL(req.url || "/", "http://127.0.0.1");
  if (url.pathname !== VOICE_STREAM_PATH) {
    return false;
  }

  const upgradeHeader = String(req.headers.upgrade || "").toLowerCase();
  const wsKey = typeof req.headers["sec-websocket-key"] === "string" ? req.headers["sec-websocket-key"].trim() : "";
  if (upgradeHeader !== "websocket" || !wsKey) {
    rejectUpgrade(socket, 400, "Bad Request", "invalid_websocket_upgrade");
    return true;
  }

  const auth = authorizeVoiceRequest(req, url, opts?.remoteAccessConfig);
  if (!auth.ok) {
    rejectUpgrade(socket, auth.status, auth.reason, auth.error);
    return true;
  }

  let sampleRate = 16000;
  if (url.searchParams.has("sampleRate")) {
    const parsedSr = Number(url.searchParams.get("sampleRate"));
    if (!isAllowedVoiceSampleRate(parsedSr)) {
      rejectUpgrade(socket, 400, "Bad Request", "invalid_sample_rate");
      return true;
    }
    sampleRate = parsedSr;
  }

  pruneIdleHttpSessions();
  if (totalActiveVoiceSessions() >= MAX_CONCURRENT_VOICE_SESSIONS) {
    rejectUpgrade(socket, 429, "Too Many Requests", "too_many_voice_sessions");
    return true;
  }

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

  const language = url.searchParams.get("language")?.trim() || undefined;
  const parsedMinSpeech = Number(url.searchParams.get("minSpeechMs"));
  const parsedSilence = Number(url.searchParams.get("silenceEndpointMs"));
  const parsedPartial = Number(url.searchParams.get("partialIntervalMs"));

  const session = new VoiceStreamSession({
    adapter: activeAdapterFactory({ language }),
    sampleRate,
    maxFrameBytes: MAX_VOICE_FRAME_BYTES,
    maxUtteranceBytes: MAX_VOICE_UTTERANCE_BYTES,
    ...(Number.isFinite(parsedMinSpeech) && parsedMinSpeech > 0 ? { minSpeechMs: parsedMinSpeech } : {}),
    ...(Number.isFinite(parsedSilence) && parsedSilence > 0 ? { silenceEndpointMs: parsedSilence } : {}),
    ...(Number.isFinite(parsedPartial) && parsedPartial > 0 ? { partialIntervalMs: parsedPartial } : {}),
  });

  session.on("event", (ev: VoiceStreamEvent) => {
    sendWsText(socket, JSON.stringify(serializeVoiceStreamEvent(ev)));
  });

  let recvBuf: Buffer = head.byteLength > 0 ? Buffer.from(head) : Buffer.alloc(0);
  let closed = false;

  const cleanup = () => {
    if (closed) return;
    closed = true;
    activeWsCleanups.delete(cleanup);
    session.dispose();
  };
  activeWsCleanups.add(cleanup);

  const processFrames = () => {
    while (!closed && recvBuf.byteLength >= 2) {
      const b0 = recvBuf[0]!;
      const b1 = recvBuf[1]!;
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      let payloadLen = b1 & 0x7f;
      let offset = 2;

      if (payloadLen === 126) {
        if (recvBuf.byteLength < 4) return;
        payloadLen = recvBuf.readUInt16BE(2);
        offset = 4;
      } else if (payloadLen === 127) {
        if (recvBuf.byteLength < 10) return;
        const bigLen = recvBuf.readBigUInt64BE(2);
        if (bigLen > BigInt(MAX_WS_PAYLOAD_BYTES)) {
          sendWsClose(socket, 1009, "Message too big");
          cleanup();
          return;
        }
        payloadLen = Number(bigLen);
        offset = 10;
      }

      if (payloadLen > MAX_WS_PAYLOAD_BYTES) {
        sendWsClose(socket, 1009, "Message too big");
        cleanup();
        return;
      }

      const maskLen = masked ? 4 : 0;
      const frameLen = offset + maskLen + payloadLen;
      if (recvBuf.byteLength < frameLen) return;

      let payload = Buffer.from(recvBuf.subarray(offset + maskLen, frameLen));
      if (masked) {
        const mask = recvBuf.subarray(offset, offset + 4);
        for (let i = 0; i < payload.byteLength; i++) {
          payload[i] = payload[i]! ^ mask[i & 3]!;
        }
      }
      recvBuf = recvBuf.subarray(frameLen);

      if (opcode === 0x8) {
        sendWsClose(socket, 1000, "Normal closure");
        cleanup();
        return;
      }
      if (opcode === 0x9) {
        try {
          socket.write(encodeWsFrame(0xA, payload));
        } catch {
          // ignore
        }
        continue;
      }
      if (opcode === 0x2) {
        // Binary PCM16 frame
        if (payload.byteLength >= 2) {
          session.pushFrame({
            pcm16: bufferToInt16Array(payload),
            sampleRate,
            timestampMs: Date.now(),
          });
        }
        continue;
      }
      if (opcode === 0x1) {
        // Text JSON control frame
        try {
          const msg = JSON.parse(payload.toString("utf8")) as { type?: string; reason?: string };
          if (msg.type === "interrupt") {
            session.interrupt(typeof msg.reason === "string" ? msg.reason : "user");
          } else if (msg.type === "flush" || msg.type === "end") {
            void session.flush(Date.now()).then(
              (res) => {
                if (!closed) {
                  sendWsText(
                    socket,
                    JSON.stringify({ type: "flush_ack", ok: res.flushed, utteranceId: res.utteranceId }),
                  );
                }
              },
              (err: unknown) => {
                if (!closed) {
                  sendWsText(
                    socket,
                    JSON.stringify({
                      type: "flush_ack",
                      ok: false,
                      error: err instanceof Error ? err.message : String(err),
                    }),
                  );
                }
              },
            );
          } else if (msg.type === "close") {
            sendWsClose(socket, 1000, "Client requested close");
            cleanup();
            return;
          }
        } catch {
          sendWsText(socket, JSON.stringify({ type: "error", stage: "frame", error: "invalid_json_control_frame" }));
        }
      }
    }
  };

  socket.on("data", (chunk: Buffer) => {
    if (closed) return;
    if (recvBuf.byteLength + chunk.byteLength > MAX_WS_RECV_BUFFER_BYTES) {
      sendWsClose(socket, 1009, "Message too big");
      cleanup();
      return;
    }
    recvBuf = recvBuf.byteLength === 0 ? chunk : Buffer.concat([recvBuf, chunk]);
    processFrames();
  });
  socket.on("close", cleanup);
  socket.on("end", cleanup);
  socket.on("error", cleanup);

  if (recvBuf.byteLength > 0) {
    processFrames();
  }

  return true;
}
