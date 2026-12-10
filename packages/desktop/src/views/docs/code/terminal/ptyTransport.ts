/**
 * PTY transport for the xterm.js terminal — push-based, no polling.
 *
 * Output arrives over `GET /api/ide/terminal/sessions/:id/stream?after=<seq>` (SSE). Every chunk carries a
 * monotonically increasing `seq`; the transport remembers the last one it rendered, so after a dropped connection it
 * reconnects (exponential backoff, capped) with `after=<lastSeq>` and receives exactly the missed output. Chunks at or
 * below `lastSeq` are dropped (no duplicates); a server `reset` (resume point already evicted from the ring buffer)
 * makes the terminal clear itself before the replay. Exit / 404 stop the stream for good.
 *
 * Window size: `resize(cols, rows)` is debounced and only sent when it differs from what the PTY already has; resize
 * requests are serialized (one in flight) and coalesced to the latest size so the PTY never ends on a stale one.
 * Keystrokes of one frame are coalesced into one write. `dispose()` aborts the stream and leaves no timers.
 */

export interface PtyChunk {
  seq: number;
  data: string;
}

export interface PtyStreamReady {
  firstSeq: number;
  latestSeq: number;
  alive: boolean;
  exitCode: number | null;
}

export interface PtyStreamHandlers {
  onReady?(info: PtyStreamReady): void;
  onChunk(chunk: PtyChunk): void;
  /** the requested resume point is no longer buffered — clear and accept the replay that follows */
  onReset(info: { firstSeq: number; latestSeq: number }): void;
  onExit(info: { exitCode: number | null; closed?: boolean }): void;
  /** connection dropped/failed; `fatal` (e.g. 404 unknown session) means do not reconnect */
  onError(err: { fatal: boolean; error: string }): void;
}

export interface PtyStreamHandle {
  close(): void;
}

export interface PtyApi {
  create(
    cwd?: string,
  ): Promise<{ ok: boolean; session?: { id: string; cwd: string; alive: boolean; cols?: number; rows?: number }; error?: string }>;
  /** Open the output stream after `afterSeq`. Defaults to the built-in HTTP SSE client when omitted. */
  stream?(sessionId: string, afterSeq: number, handlers: PtyStreamHandlers): PtyStreamHandle;
  /** Resize the running PTY. Defaults to `POST …/resize` when omitted. */
  resize?(sessionId: string, cols: number, rows: number): Promise<{ ok: boolean; error?: string }>;
  write(sessionId: string, data: string): Promise<{ ok: boolean; error?: string }>;
  signal(sessionId: string, signal: "SIGINT" | "SIGTERM"): Promise<{ ok: boolean; error?: string }>;
  close(sessionId: string): Promise<boolean>;
  /** @deprecated output is streamed now; accepted for older hosts and never called. */
  poll?(sessionId: string, sinceSeq: number): Promise<unknown>;
}

export type ResolvedPtyApi = PtyApi & Required<Pick<PtyApi, "stream" | "resize">>;

export interface PtyStatus {
  alive: boolean;
  exitCode: number | null;
  error: string | null;
  connecting: boolean;
  cwd: string;
}

export interface PtyTransportEvents {
  onData(data: string): void;
  onStatus(status: PtyStatus): void;
  /** server could not resume contiguously: clear the screen, a full replay follows */
  onReset?(): void;
}

export interface PtyTransport {
  start(cwd?: string): Promise<boolean>;
  write(data: string): void;
  resize(cols: number, rows: number): void;
  interrupt(): Promise<void>;
  dispose(): Promise<void>;
}

export const PTY_STREAM = {
  reconnectBaseMs: 250,
  reconnectMaxMs: 5000,
  resizeDebounceMs: 120,
  writeCoalesceMs: 16,
} as const;

const RECONNECTING_MESSAGE = "终端连接中断，正在重连…";

function isValidDim(n: number): boolean {
  return Number.isInteger(n) && n >= 2 && n <= 1000;
}

export class StreamingPtyTransport implements PtyTransport {
  private sessionId: string | null = null;
  private lastSeq = 0;
  private handle: PtyStreamHandle | null = null;
  /** bumps on every (re)connect so callbacks of a dead connection are ignored */
  private connection = 0;
  private attempts = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private writeTimer: ReturnType<typeof setTimeout> | null = null;
  private resizeTimer: ReturnType<typeof setTimeout> | null = null;
  private pendingWrite = "";
  private desiredSize: { cols: number; rows: number } | null = null;
  private appliedSize: { cols: number; rows: number } | null = null;
  private resizeInFlight = false;
  private disposed = false;
  private alive = false;
  private status: PtyStatus = { alive: false, exitCode: null, error: null, connecting: false, cwd: "" };

  constructor(
    private readonly api: ResolvedPtyApi,
    private readonly events: PtyTransportEvents,
  ) {}

  get id(): string | null {
    return this.sessionId;
  }

  async start(cwd?: string): Promise<boolean> {
    this.emit({ connecting: true, error: null, exitCode: null });
    const res = await this.api.create(cwd);
    if (this.disposed) {
      if (res.session) void this.api.close(res.session.id);
      return false;
    }
    if (!res.ok || !res.session) {
      this.emit({ connecting: false, alive: false, error: res.error ?? "无法启动本机 PTY 终端会话" });
      return false;
    }
    const { session } = res;
    this.sessionId = session.id;
    this.lastSeq = 0;
    this.alive = session.alive;
    if (typeof session.cols === "number" && typeof session.rows === "number") {
      this.appliedSize = { cols: session.cols, rows: session.rows };
    }
    this.emit({ connecting: false, alive: session.alive, cwd: session.cwd || cwd || "" });
    this.connect();
    if (this.desiredSize) this.scheduleResize();
    return true;
  }

  write(data: string): void {
    if (this.disposed || !data) return;
    this.pendingWrite += data;
    if (this.writeTimer !== null) return;
    this.writeTimer = setTimeout(() => {
      this.writeTimer = null;
      void this.flushWrite();
    }, PTY_STREAM.writeCoalesceMs);
  }

  resize(cols: number, rows: number): void {
    if (this.disposed || !isValidDim(cols) || !isValidDim(rows)) return;
    this.desiredSize = { cols, rows };
    this.scheduleResize();
  }

  async interrupt(): Promise<void> {
    this.pendingWrite = "";
    this.clearWriteTimer();
    if (!this.sessionId) return;
    const res = await this.api.signal(this.sessionId, "SIGINT");
    if (!res.ok && res.error) this.emit({ error: res.error });
  }

  async dispose(): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;
    this.disconnect();
    this.clearWriteTimer();
    if (this.resizeTimer !== null) clearTimeout(this.resizeTimer);
    this.resizeTimer = null;
    const id = this.sessionId;
    this.sessionId = null;
    if (id) await this.api.close(id);
  }

  private connect(): void {
    if (this.disposed || !this.sessionId || !this.alive) return;
    const token = ++this.connection;
    const current = () => token === this.connection && !this.disposed;
    this.handle = this.api.stream(this.sessionId, this.lastSeq, {
      onReady: (info) => {
        if (!current()) return;
        this.attempts = 0;
        if (this.status.error === RECONNECTING_MESSAGE) this.emit({ error: null });
        if (!info.alive) this.alive = false;
      },
      onChunk: (chunk) => {
        if (!current() || chunk.seq <= this.lastSeq) return;
        this.lastSeq = chunk.seq;
        this.attempts = 0;
        this.events.onData(chunk.data);
      },
      onReset: () => {
        if (!current()) return;
        this.lastSeq = 0;
        this.events.onReset?.();
      },
      onExit: (info) => {
        if (!current()) return;
        this.alive = false;
        this.disconnect();
        this.emit({ alive: false, exitCode: info.exitCode, error: null });
      },
      onError: (err) => {
        if (!current()) return;
        this.disconnect();
        if (err.fatal) {
          this.alive = false;
          this.emit({ alive: false, error: err.error || "终端连接中断" });
          return;
        }
        this.emit({ error: RECONNECTING_MESSAGE });
        this.scheduleReconnect();
      },
    });
  }

  private disconnect(): void {
    this.connection += 1;
    if (this.reconnectTimer !== null) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    const handle = this.handle;
    this.handle = null;
    handle?.close();
  }

  private scheduleReconnect(): void {
    const delay = Math.min(PTY_STREAM.reconnectMaxMs, PTY_STREAM.reconnectBaseMs * 2 ** this.attempts);
    this.attempts += 1;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, delay);
  }

  private scheduleResize(): void {
    if (this.resizeTimer !== null) clearTimeout(this.resizeTimer);
    this.resizeTimer = setTimeout(() => {
      this.resizeTimer = null;
      void this.flushResize();
    }, PTY_STREAM.resizeDebounceMs);
  }

  /**
   * At most one resize request is in flight: the server may process concurrent requests in any order and end on a
   * stale size. While one is pending, newer sizes only overwrite `desiredSize`; once it settles the latest desired size
   * (if it still differs from what was applied) is sent next — intermediate sizes are dropped.
   */
  private async flushResize(): Promise<void> {
    if (this.resizeInFlight) return; // the running loop below picks up the latest desiredSize when it settles
    this.resizeInFlight = true;
    try {
      for (;;) {
        const size = this.desiredSize;
        const id = this.sessionId;
        if (!size || !id || this.disposed || !this.alive) return; // re-sent by start() once the session exists
        if (this.appliedSize && this.appliedSize.cols === size.cols && this.appliedSize.rows === size.rows) return;
        this.appliedSize = size;
        const res = await this.api.resize(id, size.cols, size.rows);
        if (!res.ok) {
          this.appliedSize = null; // allow a retry on the next resize
          if (this.desiredSize === size) return; // no newer request — do not spin on a failing endpoint
        }
      }
    } finally {
      this.resizeInFlight = false;
    }
  }

  private async flushWrite(): Promise<void> {
    const data = this.pendingWrite;
    this.pendingWrite = "";
    if (!data || !this.sessionId || this.disposed) return;
    const res = await this.api.write(this.sessionId, data);
    if (!res.ok) this.emit({ error: res.error ?? "写入终端失败" });
  }

  private clearWriteTimer(): void {
    if (this.writeTimer !== null) clearTimeout(this.writeTimer);
    this.writeTimer = null;
  }

  private emit(patch: Partial<PtyStatus>): void {
    this.status = { ...this.status, ...patch };
    this.events.onStatus(this.status);
  }
}
