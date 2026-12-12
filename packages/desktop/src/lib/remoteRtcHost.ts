import { useEffect, useRef } from "react";

interface RemoteScreenSourceResult {
  ok: boolean;
  sourceId?: string;
  name?: string;
  displayId?: string;
  count?: number;
  error?: string;
}

export type RemoteRtcQualityPreset = "2k" | "1080p" | "eco";

export interface RemoteRtcQualityConfig {
  maxWidth: number;
  maxHeight: number;
  maxFrameRate: number;
  maxBitrate: number;
}

export const REMOTE_RTC_QUALITY_PRESETS: Record<RemoteRtcQualityPreset, RemoteRtcQualityConfig> = {
  "2k": { maxWidth: 2560, maxHeight: 1600, maxFrameRate: 30, maxBitrate: 7_000_000 },
  "1080p": { maxWidth: 1920, maxHeight: 1200, maxFrameRate: 30, maxBitrate: 3_500_000 },
  eco: { maxWidth: 1280, maxHeight: 800, maxFrameRate: 20, maxBitrate: 1_500_000 },
};

export const DEFAULT_REMOTE_RTC_QUALITY: RemoteRtcQualityPreset = "2k";

function resolveQualityPreset(raw: unknown): RemoteRtcQualityPreset {
  if (raw === "2k" || raw === "1080p" || raw === "eco") return raw;
  return DEFAULT_REMOTE_RTC_QUALITY;
}

interface PendingRtcOffer {
  sessionId: string;
  display?: number;
  quality?: RemoteRtcQualityPreset;
  offer: { sdp: string; type: "offer"; at: number };
  createdAt: number;
  updatedAt: number;
}

interface HostRtcSession {
  sessionId: string;
  closed: boolean;
  pc: RTCPeerConnection | null;
  stream: MediaStream | null;
  dc: RTCDataChannel | null;
  disconnectTimer: number | null;
  scrollTimer: number | null;
  moveTimer: number | null;
  cleanup: () => void;
}

const API_ORIGIN =
  typeof window !== "undefined" && window.location.protocol === "file:"
    ? "http://127.0.0.1:19300"
    : "";

const ICE_SERVERS: RTCIceServer[] = [
  { urls: ["stun:stun.l.google.com:19302", "stun:stun.cloudflare.com:3478"] },
];

const PENDING_POLL_INTERVAL_MS = 1500;
const MAX_CONSECUTIVE_SIGNAL_FAILURES = 5;
const ALLOWED_DC_ACTIONS = new Set([
  "click",
  "double_click",
  "right_click",
  "scroll",
  "hotkey",
  "type_text",
  "move",
]);

function getElectronScreenSourceFn():
  | ((displayIndex?: number) => Promise<RemoteScreenSourceResult>)
  | null {
  if (typeof window === "undefined") return null;
  const win = window as unknown as {
    threePace?: { getRemoteScreenSource?: (displayIndex?: number) => Promise<RemoteScreenSourceResult> };
    threePaceDesktop?: { getRemoteScreenSource?: (displayIndex?: number) => Promise<RemoteScreenSourceResult> };
  };
  return win.threePace?.getRemoteScreenSource ?? win.threePaceDesktop?.getRemoteScreenSource ?? null;
}

function preferH264OnTransceiver(transceiver: RTCRtpTransceiver): void {
  try {
    if (typeof transceiver.setCodecPreferences !== "function") return;
    if (typeof RTCRtpSender === "undefined" || typeof RTCRtpSender.getCapabilities !== "function") return;
    const caps = RTCRtpSender.getCapabilities("video");
    if (!caps || !Array.isArray(caps.codecs) || caps.codecs.length === 0) return;
    const h264 = caps.codecs.filter((c) => c.mimeType.toLowerCase() === "video/h264");
    if (h264.length === 0) return;
    const rest = caps.codecs.filter((c) => c.mimeType.toLowerCase() !== "video/h264");
    transceiver.setCodecPreferences([...h264, ...rest]);
  } catch {
    // Ignore unsupported codec preference errors
  }
}

async function postLocalSignal(payload: Record<string, unknown>): Promise<void> {
  try {
    await fetch(`${API_ORIGIN}/api/remote-control/rtc-signal`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
  } catch {
    // Ignore transient network errors
  }
}

async function executeLocalAction(payload: Record<string, unknown>): Promise<void> {
  try {
    await fetch(`${API_ORIGIN}/api/remote-control/action`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
  } catch {
    // Ignore transient network errors
  }
}

function normalizeDataChannelAction(raw: Record<string, unknown>): Record<string, unknown> | null {
  const action = typeof raw.action === "string" ? raw.action.trim() : "";
  if (!action || !ALLOWED_DC_ACTIONS.has(action)) return null;
  if (action === "double_click") {
    return { ...raw, action: "click", button: "double" };
  }
  if (action === "right_click") {
    return { ...raw, action: "click", button: "right" };
  }
  return raw;
}

async function applyVideoQualityPreset(
  sender: RTCRtpSender,
  track: MediaStreamTrack | null,
  preset: RemoteRtcQualityPreset,
): Promise<void> {
  const cfg = REMOTE_RTC_QUALITY_PRESETS[preset];
  let scaleResolutionDownBy = 1;
  try {
    const settings = track?.getSettings?.();
    const trackW = typeof settings?.width === "number" && settings.width > 0 ? settings.width : 0;
    const trackH = typeof settings?.height === "number" && settings.height > 0 ? settings.height : 0;
    if (trackW > 0 && trackH > 0) {
      scaleResolutionDownBy = Math.max(1, trackW / cfg.maxWidth, trackH / cfg.maxHeight);
    }
  } catch {
    scaleResolutionDownBy = 1;
  }

  try {
    const params = sender.getParameters();
    params.degradationPreference = "maintain-resolution";
    if (!params.encodings || params.encodings.length === 0) {
      params.encodings = [{}];
    }
    params.encodings[0] = {
      ...params.encodings[0],
      maxBitrate: cfg.maxBitrate,
      maxFramerate: cfg.maxFrameRate,
      scaleResolutionDownBy,
    };
    await sender.setParameters(params);
  } catch {
    // Fallback if scaleResolutionDownBy / maxFramerate isn't accepted by runtime
    try {
      const params = sender.getParameters();
      params.degradationPreference = "maintain-resolution";
      if (!params.encodings || params.encodings.length === 0) {
        params.encodings = [{}];
      }
      params.encodings[0] = {
        ...params.encodings[0],
        maxBitrate: cfg.maxBitrate,
      };
      await sender.setParameters(params);
    } catch {
      // ignore bitrate parameter errors
    }
  }
}

async function startHostSession(
  offer: PendingRtcOffer,
  getScreenSource: (displayIndex?: number) => Promise<RemoteScreenSourceResult>,
  activeSessions: Map<string, HostRtcSession>,
): Promise<void> {
  const { sessionId } = offer;

  const session: HostRtcSession = {
    sessionId,
    closed: false,
    pc: null,
    stream: null,
    dc: null,
    disconnectTimer: null,
    scrollTimer: null,
    moveTimer: null,
    cleanup: () => {},
  };

  let scrollAcc = { dx: 0, dy: 0, x: 0.5, y: 0.5 };
  let movePending: { x: number; y: number } | null = null;

  const cleanup = () => {
    if (session.closed) return;
    session.closed = true;
    if (session.disconnectTimer !== null) {
      window.clearTimeout(session.disconnectTimer);
      session.disconnectTimer = null;
    }
    if (session.scrollTimer !== null) {
      window.clearTimeout(session.scrollTimer);
      session.scrollTimer = null;
    }
    if (session.moveTimer !== null) {
      window.clearTimeout(session.moveTimer);
      session.moveTimer = null;
    }
    try {
      session.dc?.close();
    } catch {
      // ignore
    }
    session.dc = null;
    if (session.stream) {
      for (const track of session.stream.getTracks()) {
        try {
          track.stop();
        } catch {
          // ignore
        }
      }
      session.stream = null;
    }
    if (session.pc) {
      try {
        session.pc.close();
      } catch {
        // ignore
      }
      session.pc = null;
    }
    if (activeSessions.get(sessionId) === session) {
      activeSessions.delete(sessionId);
    }
  };
  session.cleanup = cleanup;
  activeSessions.set(sessionId, session);

  try {
    const srcRes = await getScreenSource(offer.display);
    if (session.closed) return;
    if (!srcRes?.ok || !srcRes.sourceId) {
      cleanup();
      await postLocalSignal({ sessionId, role: "host", kind: "bye" });
      return;
    }

    const initialPreset = resolveQualityPreset(offer.quality);
    const initialQuality = REMOTE_RTC_QUALITY_PRESETS[initialPreset];

    const constraints = {
      audio: false,
      video: {
        mandatory: {
          chromeMediaSource: "desktop",
          chromeMediaSourceId: srcRes.sourceId,
          maxWidth: initialQuality.maxWidth,
          maxHeight: initialQuality.maxHeight,
          maxFrameRate: initialQuality.maxFrameRate,
        },
      },
    } as unknown as MediaStreamConstraints;

    const stream = await navigator.mediaDevices.getUserMedia(constraints);
    if (session.closed) {
      for (const t of stream.getTracks()) t.stop();
      return;
    }
    session.stream = stream;

    const videoTrack = stream.getVideoTracks()[0];
    if (videoTrack) {
      try {
        videoTrack.contentHint = "detail";
      } catch {
        // ignore
      }
      videoTrack.onended = () => {
        cleanup();
        void postLocalSignal({ sessionId, role: "host", kind: "bye" });
      };
    }

    const pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });
    session.pc = pc;

    let videoSender: RTCRtpSender | null = null;
    for (const track of stream.getTracks()) {
      const sender = pc.addTrack(track, stream);
      const transceiver = pc.getTransceivers().find((tr) => tr.sender === sender);
      if (transceiver) {
        preferH264OnTransceiver(transceiver);
      }
      if (track.kind === "video") {
        videoSender = sender;
        await applyVideoQualityPreset(sender, track, initialPreset);
      }
    }

    pc.onicecandidate = (evt) => {
      if (session.closed || !evt.candidate) return;
      void postLocalSignal({
        sessionId,
        role: "host",
        kind: "ice",
        candidate: evt.candidate.toJSON(),
      });
    };

    pc.oniceconnectionstatechange = () => {
      if (session.closed) return;
      const state = pc.iceConnectionState;
      if (state === "failed" || state === "closed") {
        cleanup();
      } else if (state === "disconnected") {
        if (session.disconnectTimer === null) {
          session.disconnectTimer = window.setTimeout(() => {
            session.disconnectTimer = null;
            if (!session.closed && (pc.iceConnectionState === "disconnected" || pc.iceConnectionState === "failed")) {
              cleanup();
            }
          }, 4000);
        }
      } else if (state === "connected" || state === "completed") {
        if (session.disconnectTimer !== null) {
          window.clearTimeout(session.disconnectTimer);
          session.disconnectTimer = null;
        }
      }
    };

    pc.ondatachannel = (evt) => {
      if (session.closed) return;
      const dc = evt.channel;
      if (dc.label !== "remote-input") return;
      session.dc = dc;

      dc.onmessage = (msgEvt) => {
        if (session.closed || typeof msgEvt.data !== "string") return;
        let parsed: Record<string, unknown>;
        try {
          const obj = JSON.parse(msgEvt.data);
          if (!obj || typeof obj !== "object" || Array.isArray(obj)) return;
          parsed = obj as Record<string, unknown>;
        } catch {
          return;
        }

        if (parsed.action === "set_quality") {
          const nextPreset = resolveQualityPreset(parsed.preset ?? parsed.quality);
          if (videoSender) {
            void applyVideoQualityPreset(videoSender, videoTrack ?? null, nextPreset);
          }
          return;
        }

        const normalized = normalizeDataChannelAction(parsed);
        if (!normalized) return;

        if (normalized.action === "scroll") {
          const dx = typeof normalized.dx === "number" && Number.isFinite(normalized.dx) ? normalized.dx : 0;
          const dy = typeof normalized.dy === "number" && Number.isFinite(normalized.dy) ? normalized.dy : 0;
          scrollAcc.dx += dx;
          scrollAcc.dy += dy;
          if (typeof normalized.x === "number" && Number.isFinite(normalized.x)) scrollAcc.x = normalized.x;
          if (typeof normalized.y === "number" && Number.isFinite(normalized.y)) scrollAcc.y = normalized.y;
          if (session.scrollTimer === null) {
            session.scrollTimer = window.setTimeout(() => {
              session.scrollTimer = null;
              if (session.closed) return;
              const flushDx = Math.max(-480, Math.min(480, Math.round(scrollAcc.dx)));
              const flushDy = Math.max(-480, Math.min(480, Math.round(scrollAcc.dy)));
              const flushX = scrollAcc.x;
              const flushY = scrollAcc.y;
              scrollAcc = { dx: 0, dy: 0, x: flushX, y: flushY };
              if (flushDx === 0 && flushDy === 0) return;
              void executeLocalAction({ action: "scroll", dx: flushDx, dy: flushDy, x: flushX, y: flushY });
            }, 25);
          }
          return;
        }

        if (normalized.action === "move") {
          if (
            typeof normalized.x === "number" &&
            Number.isFinite(normalized.x) &&
            typeof normalized.y === "number" &&
            Number.isFinite(normalized.y)
          ) {
            movePending = { x: normalized.x, y: normalized.y };
            if (session.moveTimer === null) {
              session.moveTimer = window.setTimeout(() => {
                session.moveTimer = null;
                if (session.closed || !movePending) return;
                const pt = movePending;
                movePending = null;
                void executeLocalAction({ action: "move", x: pt.x, y: pt.y });
              }, 25);
            }
          }
          return;
        }

        void executeLocalAction(normalized);
      };
    };

    await pc.setRemoteDescription({ type: "offer", sdp: offer.offer.sdp });
    if (session.closed) return;

    const answer = await pc.createAnswer();
    if (session.closed) return;
    await pc.setLocalDescription(answer);
    if (session.closed) return;

    await postLocalSignal({
      sessionId,
      role: "host",
      kind: "answer",
      sdp: answer.sdp,
    });

    // Long-poll loop for viewer ICE candidates & bye
    let sinceSeq = 0;
    let consecutiveFailures = 0;
    try {
      while (!session.closed) {
        try {
          const res = await fetch(
            `${API_ORIGIN}/api/remote-control/rtc-signal?sessionId=${encodeURIComponent(sessionId)}&role=host&since=${sinceSeq}&waitMs=1500&haveSdp=1`,
          );
          if (session.closed) break;
          if (!res.ok) {
            consecutiveFailures += 1;
            if (consecutiveFailures >= MAX_CONSECUTIVE_SIGNAL_FAILURES) break;
            await new Promise((r) => window.setTimeout(r, 800));
            continue;
          }
          const data = (await res.json().catch(() => null)) as {
            ok?: boolean;
            candidates?: Array<{ seq: number; candidate: RTCIceCandidateInit }>;
            lastSeq?: number;
            closed?: boolean;
          } | null;
          if (session.closed) break;
          if (!data || data.ok === false) {
            consecutiveFailures += 1;
            if (consecutiveFailures >= MAX_CONSECUTIVE_SIGNAL_FAILURES) break;
            await new Promise((r) => window.setTimeout(r, 800));
            continue;
          }
          consecutiveFailures = 0;
          if (data.closed) {
            break;
          }
          if (Array.isArray(data.candidates)) {
            for (const item of data.candidates) {
              if (typeof item.seq === "number" && item.seq > sinceSeq) {
                sinceSeq = item.seq;
              }
              if (item.candidate && !session.closed) {
                try {
                  await pc.addIceCandidate(new RTCIceCandidate(item.candidate));
                } catch {
                  // ignore stale candidate
                }
              }
            }
          }
          if (typeof data.lastSeq === "number" && data.lastSeq > sinceSeq) {
            sinceSeq = data.lastSeq;
          }
        } catch {
          if (session.closed) break;
          consecutiveFailures += 1;
          if (consecutiveFailures >= MAX_CONSECUTIVE_SIGNAL_FAILURES) break;
          await new Promise((r) => window.setTimeout(r, 800));
        }
      }
    } finally {
      cleanup();
    }
  } catch {
    cleanup();
    await postLocalSignal({ sessionId, role: "host", kind: "bye" });
  } finally {
    cleanup();
  }
}

export function useRemoteRtcHost(opts?: { triggerKey?: string | number | null }): void {
  const activeSessionsRef = useRef<Map<string, HostRtcSession>>(new Map());
  const pollNowRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    const getScreenSource = getElectronScreenSourceFn();
    if (!getScreenSource) return;

    let cancelled = false;
    let inFlight = false;
    const sessions = activeSessionsRef.current;

    const pollPending = async () => {
      if (cancelled || inFlight) return;
      inFlight = true;
      try {
        const res = await fetch(`${API_ORIGIN}/api/remote-control/rtc-pending`);
        if (cancelled || !res.ok) return;
        const data = (await res.json().catch(() => null)) as {
          ok?: boolean;
          offers?: PendingRtcOffer[];
        } | null;
        if (cancelled || !data?.ok || !Array.isArray(data.offers)) return;
        for (const offer of data.offers) {
          if (!offer?.sessionId || !offer?.offer?.sdp) continue;
          if (sessions.has(offer.sessionId)) continue;
          void startHostSession(offer, getScreenSource, sessions);
        }
      } catch {
        // Ignore transient poll failure
      } finally {
        inFlight = false;
      }
    };

    pollNowRef.current = () => {
      void pollPending();
    };

    void pollPending();
    const timer = window.setInterval(() => {
      void pollPending();
    }, PENDING_POLL_INTERVAL_MS);

    return () => {
      cancelled = true;
      pollNowRef.current = null;
      window.clearInterval(timer);
      for (const s of Array.from(sessions.values())) {
        s.cleanup();
      }
      sessions.clear();
    };
  }, []);

  useEffect(() => {
    if (opts?.triggerKey) {
      pollNowRef.current?.();
    }
  }, [opts?.triggerKey]);
}
