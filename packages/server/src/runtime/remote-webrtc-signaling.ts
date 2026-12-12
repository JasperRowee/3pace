export type WebRtcSignalRole = "viewer" | "host";
export type WebRtcSignalKind = "offer" | "answer" | "ice" | "bye";

export interface WebRtcSdpEntry {
  sdp: string;
  type: "offer" | "answer";
  at: number;
}

export interface WebRtcIceCandidateEntry {
  seq: number;
  candidate: Record<string, unknown>;
  at: number;
}

export interface WebRtcSessionMailbox {
  sessionId: string;
  display?: number;
  createdAt: number;
  updatedAt: number;
  offer: { sdp: string; type: "offer"; at: number } | null;
  answer: { sdp: string; type: "answer"; at: number } | null;
  viewerCandidates: WebRtcIceCandidateEntry[];
  hostCandidates: WebRtcIceCandidateEntry[];
  closed: boolean;
}

export interface PostWebRtcSignalInput {
  role: WebRtcSignalRole;
  kind: WebRtcSignalKind;
  sdp?: string;
  candidate?: Record<string, unknown>;
  display?: number;
}

export interface PostWebRtcSignalResult {
  ok: boolean;
  statusCode?: number;
  error?: string;
  sessionId?: string;
  seq?: number;
  closed?: boolean;
}

export interface PollWebRtcSignalsOptions {
  role: WebRtcSignalRole;
  sinceSeq?: number;
  waitMs?: number;
  haveSdp?: boolean;
}

export interface PollWebRtcSignalsResult {
  ok: boolean;
  sessionId: string;
  offer?: { sdp: string; type: "offer"; at: number } | null;
  answer?: { sdp: string; type: "answer"; at: number } | null;
  candidates: WebRtcIceCandidateEntry[];
  lastSeq: number;
  closed: boolean;
  display?: number;
}

export interface PendingWebRtcOffer {
  sessionId: string;
  display?: number;
  offer: { sdp: string; type: "offer"; at: number };
  createdAt: number;
  updatedAt: number;
}

export const WEBRTC_MAILBOX_TTL_MS = 180_000;
export const WEBRTC_MAX_SDP_BYTES = 64 * 1024;
export const WEBRTC_MAX_CANDIDATE_BYTES = 4 * 1024;
export const WEBRTC_MAX_ICE_CANDIDATES_PER_SIDE = 128;
export const WEBRTC_MAX_WAIT_MS = 2_500;
const CLEANUP_INTERVAL_MS = 30_000;
const CLOSED_RETENTION_MS = 15_000;

interface InternalMailbox extends WebRtcSessionMailbox {
  nextViewerSeq: number;
  nextHostSeq: number;
  closedAt: number | null;
  waiters: Set<() => void>;
}

function isPlainRecord(val: unknown): val is Record<string, unknown> {
  return Boolean(val) && typeof val === "object" && !Array.isArray(val);
}

function clampWaitMs(raw?: number): number {
  if (typeof raw !== "number" || !Number.isFinite(raw) || raw <= 0) return 0;
  return Math.min(WEBRTC_MAX_WAIT_MS, Math.round(raw));
}

function normalizeDisplay(raw?: number): number | undefined {
  if (typeof raw !== "number" || !Number.isInteger(raw)) return undefined;
  if (raw < 0 || raw > 16) return undefined;
  return raw;
}

export class RemoteWebRtcSignalingStore {
  private readonly mailboxes = new Map<string, InternalMailbox>();
  private readonly ttlMs: number;
  private cleanupTimer: ReturnType<typeof setInterval> | null = null;
  private disposed = false;

  constructor(opts?: { ttlMs?: number; cleanupIntervalMs?: number }) {
    this.ttlMs = opts?.ttlMs ?? WEBRTC_MAILBOX_TTL_MS;
    const interval = opts?.cleanupIntervalMs ?? CLEANUP_INTERVAL_MS;
    this.cleanupTimer = setInterval(() => {
      this.pruneExpired();
    }, interval);
    this.cleanupTimer.unref?.();
  }

  private getOrCreateMailbox(sessionId: string, display?: number): InternalMailbox {
    let mb = this.mailboxes.get(sessionId);
    const now = Date.now();
    if (!mb) {
      mb = {
        sessionId,
        display: normalizeDisplay(display),
        createdAt: now,
        updatedAt: now,
        offer: null,
        answer: null,
        viewerCandidates: [],
        hostCandidates: [],
        closed: false,
        nextViewerSeq: 1,
        nextHostSeq: 1,
        closedAt: null,
        waiters: new Set(),
      };
      this.mailboxes.set(sessionId, mb);
    } else if (!mb.closed && display !== undefined) {
      const norm = normalizeDisplay(display);
      if (norm !== undefined) mb.display = norm;
    }
    return mb;
  }

  private wakeWaiters(mb: InternalMailbox): void {
    if (mb.waiters.size === 0) return;
    const list = Array.from(mb.waiters);
    mb.waiters.clear();
    for (const wake of list) {
      try {
        wake();
      } catch {
        // ignore
      }
    }
  }

  public pruneExpired(now = Date.now()): number {
    let removed = 0;
    for (const [id, mb] of this.mailboxes.entries()) {
      const closedExpired = mb.closed && mb.closedAt !== null && now - mb.closedAt > CLOSED_RETENTION_MS;
      const ttlExpired = !mb.closed && now - mb.updatedAt > this.ttlMs;
      if (closedExpired || ttlExpired) {
        this.wakeWaiters(mb);
        this.mailboxes.delete(id);
        removed += 1;
      }
    }
    return removed;
  }

  public postSignal(sessionId: string, input: PostWebRtcSignalInput): PostWebRtcSignalResult {
    if (this.disposed) {
      return { ok: false, statusCode: 503, error: "signaling_store_disposed" };
    }
    const sid = typeof sessionId === "string" ? sessionId.trim() : "";
    if (!sid || sid.length > 128) {
      return { ok: false, statusCode: 400, error: "invalid_session_id" };
    }
    const { role, kind } = input;
    if (role !== "viewer" && role !== "host") {
      return { ok: false, statusCode: 400, error: "invalid_role" };
    }
    if (kind !== "offer" && kind !== "answer" && kind !== "ice" && kind !== "bye") {
      return { ok: false, statusCode: 400, error: "invalid_signal_kind" };
    }

    const now = Date.now();
    if (kind === "bye") {
      const existing = this.mailboxes.get(sid);
      if (existing) {
        existing.closed = true;
        existing.closedAt = existing.closedAt ?? now;
        existing.updatedAt = now;
        this.wakeWaiters(existing);
      } else {
        const mb = this.getOrCreateMailbox(sid, input.display);
        mb.closed = true;
        mb.closedAt = now;
        mb.updatedAt = now;
      }
      return { ok: true, sessionId: sid, closed: true };
    }

    const mb = this.getOrCreateMailbox(sid, input.display);
    if (mb.closed) {
      return { ok: false, statusCode: 410, error: "session_closed", sessionId: sid, closed: true };
    }

    if (kind === "offer") {
      if (role !== "viewer") {
        return { ok: false, statusCode: 400, error: "offer_must_come_from_viewer" };
      }
      if (typeof input.sdp !== "string" || !input.sdp.trim()) {
        return { ok: false, statusCode: 400, error: "missing_sdp" };
      }
      if (Buffer.byteLength(input.sdp, "utf8") > WEBRTC_MAX_SDP_BYTES) {
        return { ok: false, statusCode: 413, error: "sdp_too_large" };
      }
      mb.offer = { sdp: input.sdp, type: "offer", at: now };
      mb.updatedAt = now;
      this.wakeWaiters(mb);
      return { ok: true, sessionId: sid };
    }

    if (kind === "answer") {
      if (role !== "host") {
        return { ok: false, statusCode: 400, error: "answer_must_come_from_host" };
      }
      if (typeof input.sdp !== "string" || !input.sdp.trim()) {
        return { ok: false, statusCode: 400, error: "missing_sdp" };
      }
      if (Buffer.byteLength(input.sdp, "utf8") > WEBRTC_MAX_SDP_BYTES) {
        return { ok: false, statusCode: 413, error: "sdp_too_large" };
      }
      mb.answer = { sdp: input.sdp, type: "answer", at: now };
      mb.updatedAt = now;
      this.wakeWaiters(mb);
      return { ok: true, sessionId: sid };
    }

    // kind === "ice"
    if (!isPlainRecord(input.candidate)) {
      return { ok: false, statusCode: 400, error: "missing_candidate" };
    }
    let serialized: string;
    try {
      serialized = JSON.stringify(input.candidate);
    } catch {
      return { ok: false, statusCode: 400, error: "invalid_candidate" };
    }
    if (Buffer.byteLength(serialized, "utf8") > WEBRTC_MAX_CANDIDATE_BYTES) {
      return { ok: false, statusCode: 413, error: "candidate_too_large" };
    }

    const list = role === "viewer" ? mb.viewerCandidates : mb.hostCandidates;
    if (list.length >= WEBRTC_MAX_ICE_CANDIDATES_PER_SIDE) {
      return { ok: false, statusCode: 429, error: "ice_candidate_limit_exceeded" };
    }

    const seq = role === "viewer" ? mb.nextViewerSeq++ : mb.nextHostSeq++;
    list.push({ seq, candidate: input.candidate, at: now });
    mb.updatedAt = now;
    this.wakeWaiters(mb);
    return { ok: true, sessionId: sid, seq };
  }

  private buildPollResponse(
    sessionId: string,
    mb: InternalMailbox | undefined,
    role: WebRtcSignalRole,
    sinceSeq: number,
  ): { result: PollWebRtcSignalsResult; hasNewSignal: boolean } {
    if (!mb) {
      return {
        result: {
          ok: true,
          sessionId,
          ...(role === "host" ? { offer: null } : { answer: null }),
          candidates: [],
          lastSeq: sinceSeq,
          closed: false,
        },
        hasNewSignal: false,
      };
    }

    const peerCandidates = role === "host" ? mb.viewerCandidates : mb.hostCandidates;
    const filtered = peerCandidates.filter((c) => c.seq > sinceSeq);
    const lastSeq = filtered.length > 0 ? filtered[filtered.length - 1]!.seq : sinceSeq;

    if (role === "host") {
      return {
        result: {
          ok: true,
          sessionId,
          offer: mb.offer ? { ...mb.offer } : null,
          candidates: filtered.map((c) => ({ ...c })),
          lastSeq,
          closed: mb.closed,
          ...(mb.display !== undefined ? { display: mb.display } : {}),
        },
        hasNewSignal: mb.closed || filtered.length > 0 || (sinceSeq === 0 && mb.offer !== null),
      };
    }

    return {
      result: {
        ok: true,
        sessionId,
        answer: mb.answer ? { ...mb.answer } : null,
        candidates: filtered.map((c) => ({ ...c })),
        lastSeq,
        closed: mb.closed,
        ...(mb.display !== undefined ? { display: mb.display } : {}),
      },
      hasNewSignal: mb.closed || filtered.length > 0 || (sinceSeq === 0 && mb.answer !== null),
    };
  }

  public async pollSignals(sessionId: string, opts: PollWebRtcSignalsOptions): Promise<PollWebRtcSignalsResult> {
    const sid = typeof sessionId === "string" ? sessionId.trim() : "";
    const role: WebRtcSignalRole = opts.role === "host" ? "host" : "viewer";
    const sinceSeq =
      typeof opts.sinceSeq === "number" && Number.isFinite(opts.sinceSeq) && opts.sinceSeq >= 0
        ? Math.floor(opts.sinceSeq)
        : 0;
    const waitMs = clampWaitMs(opts.waitMs);
    const haveSdp = opts.haveSdp === true;

    const checkReady = (mb: InternalMailbox | undefined) => {
      const built = this.buildPollResponse(sid, mb, role, sinceSeq);
      const hasSdpNew =
        !haveSdp &&
        sinceSeq === 0 &&
        (role === "host" ? built.result.offer !== null : built.result.answer !== null);
      const ready = built.result.closed || built.result.candidates.length > 0 || hasSdpNew;
      return { result: built.result, ready };
    };

    const existing = this.mailboxes.get(sid);
    if (existing && !existing.closed) {
      existing.updatedAt = Date.now();
    }
    const initial = checkReady(existing);
    if (initial.ready || waitMs === 0 || this.disposed || !sid) {
      return initial.result;
    }

    const mb = this.getOrCreateMailbox(sid);
    if (mb.closed) {
      return checkReady(mb).result;
    }
    mb.updatedAt = Date.now();
    await new Promise<void>((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        mb.waiters.delete(done);
        resolve();
      };
      const timer = setTimeout(done, waitMs);
      timer.unref?.();
      mb.waiters.add(done);
    });

    const latest = this.mailboxes.get(sid);
    if (latest && !latest.closed) {
      latest.updatedAt = Date.now();
    }
    return checkReady(latest).result;
  }

  public listPendingOffers(): PendingWebRtcOffer[] {
    this.pruneExpired();
    const out: PendingWebRtcOffer[] = [];
    for (const mb of this.mailboxes.values()) {
      if (!mb.closed && mb.offer && !mb.answer) {
        out.push({
          sessionId: mb.sessionId,
          ...(mb.display !== undefined ? { display: mb.display } : {}),
          offer: { ...mb.offer },
          createdAt: mb.createdAt,
          updatedAt: mb.updatedAt,
        });
      }
    }
    out.sort((a, b) => a.createdAt - b.createdAt);
    return out;
  }

  public closeSession(sessionId: string): boolean {
    if (this.disposed) return false;
    const sid = typeof sessionId === "string" ? sessionId.trim() : "";
    if (!sid || sid.length > 128) return false;
    const now = Date.now();
    let mb = this.mailboxes.get(sid);
    if (!mb) {
      mb = {
        sessionId: sid,
        createdAt: now,
        updatedAt: now,
        offer: null,
        answer: null,
        viewerCandidates: [],
        hostCandidates: [],
        closed: true,
        nextViewerSeq: 1,
        nextHostSeq: 1,
        closedAt: now,
        waiters: new Set(),
      };
      this.mailboxes.set(sid, mb);
      return true;
    }
    mb.closed = true;
    mb.closedAt = mb.closedAt ?? now;
    mb.updatedAt = now;
    this.wakeWaiters(mb);
    return true;
  }

  public dispose(): void {
    this.disposed = true;
    if (this.cleanupTimer) {
      clearInterval(this.cleanupTimer);
      this.cleanupTimer = null;
    }
    for (const mb of this.mailboxes.values()) {
      this.wakeWaiters(mb);
    }
    this.mailboxes.clear();
  }
}

export const remoteWebRtcSignaling = new RemoteWebRtcSignalingStore();
