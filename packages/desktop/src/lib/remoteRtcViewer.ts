export type RemoteRtcViewerState = "connecting" | "connected" | "fallback" | "closed";
export type RemoteRtcQualityPreset = "2k" | "1080p" | "eco";

export interface RemoteRtcStats {
  fps: number;
  bitrateKbps: number;
  rttMs: number;
}

export interface RemoteRtcViewerOptions {
  target: "local" | "peer";
  sessionId: string;
  friendId?: string;
  display?: number;
  quality?: RemoteRtcQualityPreset;
  connectTimeoutMs?: number;
  onStream: (stream: MediaStream) => void;
  onStateChange: (state: RemoteRtcViewerState) => void;
  onStats?: (stats: RemoteRtcStats) => void;
}

const API_ORIGIN =
  typeof window !== "undefined" && window.location.protocol === "file:"
    ? "http://127.0.0.1:19300"
    : "";

const ICE_SERVERS: RTCIceServer[] = [
  { urls: ["stun:stun.l.google.com:19302", "stun:stun.cloudflare.com:3478"] },
];

const DEFAULT_CONNECT_TIMEOUT_MS = 4_500;

function preferH264RecvTransceiver(transceiver: RTCRtpTransceiver): void {
  try {
    if (typeof transceiver.setCodecPreferences !== "function") return;
    if (typeof RTCRtpReceiver === "undefined" || typeof RTCRtpReceiver.getCapabilities !== "function") return;
    const caps = RTCRtpReceiver.getCapabilities("video");
    if (!caps || !Array.isArray(caps.codecs) || caps.codecs.length === 0) return;
    const h264 = caps.codecs.filter((c) => c.mimeType.toLowerCase() === "video/h264");
    if (h264.length === 0) return;
    const rest = caps.codecs.filter((c) => c.mimeType.toLowerCase() !== "video/h264");
    transceiver.setCodecPreferences([...h264, ...rest]);
  } catch {
    // Ignore unsupported codec preference errors
  }
}

export class RemoteRtcViewerClient {
  private readonly opts: RemoteRtcViewerOptions;
  private pc: RTCPeerConnection | null = null;
  private dc: RTCDataChannel | null = null;
  private state: RemoteRtcViewerState = "connecting";
  private quality: RemoteRtcQualityPreset;
  private stopped = false;
  private videoFrameReady = false;
  private connectTimer: number | null = null;
  private disconnectTimer: number | null = null;
  private statsTimer: number | null = null;
  private prevBytesReceived = 0;
  private prevStatsAt = 0;

  constructor(opts: RemoteRtcViewerOptions) {
    this.opts = opts;
    this.quality = opts.quality ?? "2k";
  }

  private setState(next: RemoteRtcViewerState): void {
    if (this.state === next) return;
    this.state = next;
    try {
      this.opts.onStateChange(next);
    } catch {
      // ignore listener errors
    }
  }

  private async postSignal(payload: Record<string, unknown>): Promise<boolean> {
    try {
      const res = await fetch(`${API_ORIGIN}/api/remote-control/rtc-signal`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          target: this.opts.target,
          ...(this.opts.friendId ? { friendId: this.opts.friendId } : {}),
          sessionId: this.opts.sessionId,
          role: "viewer",
          ...payload,
        }),
      });
      return res.ok;
    } catch {
      return false;
    }
  }

  private teardownPeer(): void {
    if (this.connectTimer !== null) {
      window.clearTimeout(this.connectTimer);
      this.connectTimer = null;
    }
    if (this.disconnectTimer !== null) {
      window.clearTimeout(this.disconnectTimer);
      this.disconnectTimer = null;
    }
    if (this.statsTimer !== null) {
      window.clearInterval(this.statsTimer);
      this.statsTimer = null;
    }
    try {
      this.dc?.close();
    } catch {
      // ignore
    }
    this.dc = null;
    try {
      this.pc?.close();
    } catch {
      // ignore
    }
    this.pc = null;
  }

  private triggerFallback(): void {
    if (this.stopped) return;
    this.stopped = true;
    this.teardownPeer();
    this.setState("fallback");
    void this.postSignal({ kind: "bye" });
  }

  private startStatsLoop(): void {
    if (this.statsTimer !== null || !this.opts.onStats) return;
    this.prevBytesReceived = 0;
    this.prevStatsAt = Date.now();
    this.statsTimer = window.setInterval(() => {
      if (this.stopped || !this.pc) return;
      void this.pc
        .getStats()
        .then((report) => {
          if (this.stopped) return;
          let fps = 0;
          let bytesReceived = 0;
          let rttMs = 0;

          report.forEach((stat) => {
            if (stat.type === "inbound-rtp" && (stat as { kind?: string }).kind === "video") {
              const s = stat as { framesPerSecond?: number; bytesReceived?: number };
              if (typeof s.framesPerSecond === "number" && Number.isFinite(s.framesPerSecond)) {
                fps = Math.round(s.framesPerSecond);
              }
              if (typeof s.bytesReceived === "number" && Number.isFinite(s.bytesReceived)) {
                bytesReceived = s.bytesReceived;
              }
            } else if (
              stat.type === "candidate-pair" &&
              (stat as { state?: string; nominated?: boolean }).state === "succeeded"
            ) {
              const s = stat as { currentRoundTripTime?: number };
              if (typeof s.currentRoundTripTime === "number" && Number.isFinite(s.currentRoundTripTime)) {
                rttMs = Math.round(s.currentRoundTripTime * 1000);
              }
            }
          });

          const now = Date.now();
          const dtSec = Math.max(0.2, (now - this.prevStatsAt) / 1000);
          const deltaBytes = Math.max(0, bytesReceived - this.prevBytesReceived);
          const bitrateKbps = Math.round((deltaBytes * 8) / 1000 / dtSec);
          this.prevBytesReceived = bytesReceived;
          this.prevStatsAt = now;

          this.opts.onStats?.({ fps, bitrateKbps, rttMs });
        })
        .catch(() => {});
    }, 1000);
  }

  public async start(): Promise<void> {
    if (this.stopped) return;
    if (typeof RTCPeerConnection === "undefined") {
      this.triggerFallback();
      return;
    }

    this.setState("connecting");

    const timeoutMs = this.opts.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS;
    this.connectTimer = window.setTimeout(() => {
      this.connectTimer = null;
      if (!this.stopped && !this.videoFrameReady) {
        this.triggerFallback();
      }
    }, timeoutMs);

    try {
      const pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });
      this.pc = pc;

      const dc = pc.createDataChannel("remote-input", { ordered: true });
      this.dc = dc;
      dc.onopen = () => {
        if (this.stopped) return;
        this.sendInput({ action: "set_quality", preset: this.quality });
      };

      const transceiver = pc.addTransceiver("video", { direction: "recvonly" });
      preferH264RecvTransceiver(transceiver);

      const remoteStream = new MediaStream();
      let streamEmitted = false;

      pc.ontrack = (evt) => {
        if (this.stopped) return;
        const stream = evt.streams?.[0] ?? remoteStream;
        if (!evt.streams?.[0] && evt.track) {
          remoteStream.addTrack(evt.track);
        }
        if (!streamEmitted) {
          streamEmitted = true;
          this.opts.onStream(stream);
        }
      };

      pc.onicecandidate = (evt) => {
        if (this.stopped || !evt.candidate) return;
        void this.postSignal({
          kind: "ice",
          candidate: evt.candidate.toJSON(),
        });
      };

      pc.oniceconnectionstatechange = () => {
        if (this.stopped) return;
        const iceState = pc.iceConnectionState;
        if (iceState === "connected" || iceState === "completed") {
          if (this.disconnectTimer !== null) {
            window.clearTimeout(this.disconnectTimer);
            this.disconnectTimer = null;
          }
          // Keep connectTimer active until <video> confirms first decoded frame
          if (this.videoFrameReady) {
            if (this.connectTimer !== null) {
              window.clearTimeout(this.connectTimer);
              this.connectTimer = null;
            }
            this.setState("connected");
            this.startStatsLoop();
          }
        } else if (iceState === "failed") {
          this.triggerFallback();
        } else if (iceState === "disconnected") {
          if (this.disconnectTimer === null) {
            this.disconnectTimer = window.setTimeout(() => {
              this.disconnectTimer = null;
              if (!this.stopped && (pc.iceConnectionState === "disconnected" || pc.iceConnectionState === "failed")) {
                this.triggerFallback();
              }
            }, 3000);
          }
        }
      };

      const offer = await pc.createOffer();
      if (this.stopped) return;
      await pc.setLocalDescription(offer);
      if (this.stopped) return;

      const offerOk = await this.postSignal({
        kind: "offer",
        sdp: offer.sdp,
        quality: this.quality,
        ...(typeof this.opts.display === "number" ? { display: this.opts.display } : {}),
      });
      if (!offerOk) {
        this.triggerFallback();
        return;
      }

      // Poll for host answer & ICE candidates
      let sinceSeq = 0;
      let answerSet = false;
      const pendingCandidates: RTCIceCandidateInit[] = [];

      while (!this.stopped) {
        try {
          const qs = new URLSearchParams({
            sessionId: this.opts.sessionId,
            role: "viewer",
            since: String(sinceSeq),
            waitMs: "1500",
            target: this.opts.target,
          });
          if (this.opts.friendId) qs.set("friendId", this.opts.friendId);
          if (answerSet) qs.set("haveSdp", "1");

          const res = await fetch(`${API_ORIGIN}/api/remote-control/rtc-signal?${qs.toString()}`);
          if (this.stopped) break;
          if (!res.ok) {
            if (res.status === 403 || res.status === 404 || res.status === 410) {
              this.triggerFallback();
              break;
            }
            await new Promise((r) => window.setTimeout(r, 500));
            continue;
          }

          const data = (await res.json().catch(() => null)) as {
            ok?: boolean;
            answer?: { sdp: string; type: "answer"; at: number } | null;
            candidates?: Array<{ seq: number; candidate: RTCIceCandidateInit }>;
            lastSeq?: number;
            closed?: boolean;
          } | null;

          if (!data || this.stopped) break;
          if (data.closed) {
            this.triggerFallback();
            break;
          }

          if (!answerSet && data.answer?.sdp) {
            await pc.setRemoteDescription({ type: "answer", sdp: data.answer.sdp });
            answerSet = true;
            while (pendingCandidates.length > 0 && !this.stopped) {
              const cand = pendingCandidates.shift()!;
              try {
                await pc.addIceCandidate(new RTCIceCandidate(cand));
              } catch {
                // ignore
              }
            }
          }

          if (Array.isArray(data.candidates)) {
            for (const item of data.candidates) {
              if (typeof item.seq === "number" && item.seq > sinceSeq) {
                sinceSeq = item.seq;
              }
              if (item.candidate && !this.stopped) {
                if (answerSet) {
                  try {
                    await pc.addIceCandidate(new RTCIceCandidate(item.candidate));
                  } catch {
                    // ignore
                  }
                } else {
                  pendingCandidates.push(item.candidate);
                }
              }
            }
          }

          if (typeof data.lastSeq === "number" && data.lastSeq > sinceSeq) {
            sinceSeq = data.lastSeq;
          }
        } catch {
          if (this.stopped) break;
          await new Promise((r) => window.setTimeout(r, 500));
        }
      }
    } catch {
      this.triggerFallback();
    }
  }

  public notifyVideoFrameReady(): void {
    if (this.stopped || this.videoFrameReady) return;
    this.videoFrameReady = true;
    if (this.connectTimer !== null) {
      window.clearTimeout(this.connectTimer);
      this.connectTimer = null;
    }
    this.setState("connected");
    this.startStatsLoop();
  }

  public fallbackToJpeg(): void {
    this.triggerFallback();
  }

  public setQuality(preset: RemoteRtcQualityPreset): boolean {
    this.quality = preset;
    return this.sendInput({ action: "set_quality", preset });
  }

  public sendInput(action: Record<string, unknown>): boolean {
    if (this.stopped || !this.dc || this.dc.readyState !== "open") {
      return false;
    }
    try {
      this.dc.send(JSON.stringify(action));
      return true;
    } catch {
      return false;
    }
  }

  public close(): void {
    if (this.stopped) {
      this.setState("closed");
      return;
    }
    this.stopped = true;
    this.teardownPeer();
    this.setState("closed");
    void this.postSignal({ kind: "bye" });
  }
}
