/**
 * Track 1C: Dedicated desktop API client for Pipecat-style VoiceStream (WS + HTTP fallback)
 * and `/api/voice/status` capability checks. Keeps `lib/api.ts` untouched.
 */

export const VOICE_STREAM_WS_ENABLED_KEY = "3pace:voice-stream-ws-enabled";

export interface VoiceStreamStatusInfo {
  ready: boolean;
  engine: string;
  hasOpenAiFallback: boolean;
}

export type VoiceStreamClientEvent =
  | { type: "vad"; state: "silence" | "speech" | "endpoint"; atMs: number }
  | { type: "partial_transcript"; text: string; seq: number; utteranceId: number }
  | { type: "final_transcript"; text: string; utteranceId: number; durationMs: number }
  | { type: "barge_in"; utteranceId: number; reason: string }
  | { type: "flush_ack"; ok: boolean; utteranceId?: number; error?: string }
  | { type: "error"; error: string; stage: "partial" | "final" | "frame" };

export interface VoiceStreamWsHandle {
  sendPcm16(pcm16: Int16Array): void;
  interrupt(reason?: string): void;
  flush(timeoutMs?: number): Promise<boolean>;
  close(): void;
  isOpen(): boolean;
}

function resolveApiOrigin(): string {
  if (typeof window === "undefined") return "http://127.0.0.1:19300";
  return window.location.protocol === "file:" ? "http://127.0.0.1:19300" : "";
}

function resolveWsOrigin(): string {
  if (typeof window === "undefined") return "ws://127.0.0.1:19300";
  if (window.location.protocol === "file:") return "ws://127.0.0.1:19300";
  const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
  return `${proto}//${window.location.host}`;
}

export function isVoiceStreamWsEnabled(): boolean {
  try {
    return window.localStorage.getItem(VOICE_STREAM_WS_ENABLED_KEY) !== "false";
  } catch {
    return true;
  }
}

export function setVoiceStreamWsEnabled(enabled: boolean): void {
  try {
    window.localStorage.setItem(VOICE_STREAM_WS_ENABLED_KEY, String(enabled));
  } catch {
    // ignore storage errors
  }
}

export async function fetchVoiceStreamStatus(): Promise<VoiceStreamStatusInfo | null> {
  try {
    const res = await fetch(`${resolveApiOrigin()}/api/voice/status`, {
      method: "GET",
      headers: { Accept: "application/json" },
    });
    if (!res.ok) return null;
    const data = (await res.json()) as Partial<VoiceStreamStatusInfo>;
    return {
      ready: Boolean(data.ready),
      engine: typeof data.engine === "string" ? data.engine : "none",
      hasOpenAiFallback: Boolean(data.hasOpenAiFallback),
    };
  } catch {
    return null;
  }
}

function int16ToBase64(pcm16: Int16Array): string {
  const bytes = new Uint8Array(pcm16.buffer, pcm16.byteOffset, pcm16.byteLength);
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

export async function sendVoiceStreamChunk(params: {
  sessionId: string;
  pcm16?: Int16Array;
  sampleRate?: number;
  language?: string;
  action?: "chunk" | "interrupt" | "flush" | "end" | "close";
}): Promise<{ ok: boolean; events: VoiceStreamClientEvent[] }> {
  try {
    const body: Record<string, unknown> = {
      sessionId: params.sessionId,
      sampleRate: params.sampleRate ?? 16000,
      action: params.action ?? "chunk",
      ...(params.language ? { language: params.language } : {}),
      ...(params.pcm16 ? { pcm16Base64: int16ToBase64(params.pcm16) } : {}),
    };
    const res = await fetch(`${resolveApiOrigin()}/api/voice/stream`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!res.ok) return { ok: false, events: [] };
    const data = (await res.json()) as { ok?: boolean; events?: VoiceStreamClientEvent[] };
    return { ok: Boolean(data.ok), events: Array.isArray(data.events) ? data.events : [] };
  } catch {
    return { ok: false, events: [] };
  }
}

export function connectVoiceStreamWs(opts: {
  sampleRate?: number;
  language?: string;
  timeoutMs?: number;
  onEvent: (ev: VoiceStreamClientEvent) => void;
  onClose?: () => void;
  onError?: () => void;
}): Promise<VoiceStreamWsHandle | null> {
  if (typeof WebSocket === "undefined") {
    return Promise.resolve(null);
  }
  const sampleRate = opts.sampleRate ?? 16000;
  const params = new URLSearchParams({ sampleRate: String(sampleRate) });
  if (opts.language) params.set("language", opts.language);
  const url = `${resolveWsOrigin()}/api/voice/stream?${params.toString()}`;

  return new Promise<VoiceStreamWsHandle | null>((resolve) => {
    let settled = false;
    let ws: WebSocket;
    try {
      ws = new WebSocket(url);
      ws.binaryType = "arraybuffer";
    } catch {
      resolve(null);
      return;
    }

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try {
        ws.close();
      } catch {
        // ignore
      }
      resolve(null);
    }, opts.timeoutMs ?? 1800);

    let pendingFlush: { resolve: (ok: boolean) => void; timer: ReturnType<typeof setTimeout> } | null = null;
    const settleFlush = (ok: boolean) => {
      const current = pendingFlush;
      if (!current) return;
      pendingFlush = null;
      clearTimeout(current.timer);
      current.resolve(ok);
    };

    ws.onopen = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const handle: VoiceStreamWsHandle = {
        sendPcm16(pcm16: Int16Array) {
          if (ws.readyState !== WebSocket.OPEN) return;
          try {
            const copy = new Int16Array(pcm16);
            ws.send(copy.buffer);
          } catch {
            // ignore send errors
          }
        },
        interrupt(reason = "user") {
          if (ws.readyState !== WebSocket.OPEN) return;
          try {
            ws.send(JSON.stringify({ type: "interrupt", reason }));
          } catch {
            // ignore
          }
        },
        flush(timeoutMs = 3000): Promise<boolean> {
          if (ws.readyState !== WebSocket.OPEN) {
            return Promise.resolve(false);
          }
          settleFlush(false);
          return new Promise<boolean>((resolveFlush) => {
            const flushTimer = setTimeout(() => {
              settleFlush(false);
            }, Math.max(100, timeoutMs));
            pendingFlush = { resolve: resolveFlush, timer: flushTimer };
            try {
              ws.send(JSON.stringify({ type: "flush" }));
            } catch {
              settleFlush(false);
            }
          });
        },
        close() {
          settleFlush(false);
          if (ws.readyState === WebSocket.OPEN) {
            try {
              ws.send(JSON.stringify({ type: "close" }));
            } catch {
              // ignore
            }
          }
          try {
            ws.close();
          } catch {
            // ignore
          }
        },
        isOpen() {
          return ws.readyState === WebSocket.OPEN;
        },
      };
      resolve(handle);
    };

    ws.onmessage = (ev) => {
      if (typeof ev.data !== "string") return;
      try {
        const parsed = JSON.parse(ev.data) as VoiceStreamClientEvent;
        if (parsed && typeof parsed.type === "string") {
          opts.onEvent(parsed);
          if (parsed.type === "flush_ack") {
            settleFlush(parsed.ok !== false);
          }
        }
      } catch {
        // ignore malformed frames
      }
    };

    ws.onerror = () => {
      settleFlush(false);
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        resolve(null);
        return;
      }
      opts.onError?.();
    };

    ws.onclose = () => {
      settleFlush(false);
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        resolve(null);
        return;
      }
      opts.onClose?.();
    };
  });
}

/** Downsample Float32 PCM audio from sourceSampleRate to targetSampleRate (16kHz) Int16Array. */
export function float32ToPcm16(input: Float32Array, sourceSampleRate: number, targetSampleRate = 16000): Int16Array {
  if (input.length === 0) return new Int16Array(0);
  if (sourceSampleRate === targetSampleRate || sourceSampleRate <= 0) {
    const out = new Int16Array(input.length);
    for (let i = 0; i < input.length; i++) {
      const s = Math.max(-1, Math.min(1, input[i] ?? 0));
      out[i] = s < 0 ? Math.round(s * 0x8000) : Math.round(s * 0x7fff);
    }
    return out;
  }
  const ratio = sourceSampleRate / targetSampleRate;
  const outLen = Math.max(1, Math.floor(input.length / ratio));
  const out = new Int16Array(outLen);
  for (let i = 0; i < outLen; i++) {
    const start = Math.floor(i * ratio);
    const end = Math.min(input.length, Math.floor((i + 1) * ratio));
    let sum = 0;
    let count = 0;
    for (let j = start; j < end; j++) {
      sum += input[j] ?? 0;
      count += 1;
    }
    const sample = count > 0 ? sum / count : (input[start] ?? 0);
    const clamped = Math.max(-1, Math.min(1, sample));
    out[i] = clamped < 0 ? Math.round(clamped * 0x8000) : Math.round(clamped * 0x7fff);
  }
  return out;
}
