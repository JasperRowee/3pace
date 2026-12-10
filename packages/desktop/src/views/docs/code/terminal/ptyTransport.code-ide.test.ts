import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PTY_STREAM, type PtyApi, type PtyStatus, type PtyStreamHandlers, StreamingPtyTransport } from "./ptyTransport.ts";

interface FakeStream {
  after: number;
  handlers: PtyStreamHandlers;
  closed: boolean;
}

function makeApi(session: { cols?: number; rows?: number } = { cols: 80, rows: 24 }) {
  const streams: FakeStream[] = [];
  const api = {
    create: vi.fn(async (cwd?: string) => ({ ok: true, session: { id: "s1", cwd: cwd ?? "", alive: true, ...session } })),
    stream: vi.fn((_id: string, after: number, handlers: PtyStreamHandlers) => {
      const s: FakeStream = { after, handlers, closed: false };
      streams.push(s);
      return {
        close: () => {
          s.closed = true;
        },
      };
    }),
    resize: vi.fn(async (_id: string, _cols: number, _rows: number) => ({ ok: true }) as { ok: boolean; error?: string }),
    write: vi.fn(async () => ({ ok: true })),
    signal: vi.fn(async () => ({ ok: true })),
    close: vi.fn(async () => true),
    poll: vi.fn(async () => ({})),
  } satisfies PtyApi;
  const last = () => streams[streams.length - 1]!;
  return { api, streams, last };
}

async function flush() {
  for (let i = 0; i < 5; i += 1) await Promise.resolve();
}

function setup(session?: { cols?: number; rows?: number }) {
  const ctx = makeApi(session);
  const out: string[] = [];
  const statuses: PtyStatus[] = [];
  const resets: number[] = [];
  const t = new StreamingPtyTransport(ctx.api, {
    onData: (d) => out.push(d),
    onStatus: (s) => statuses.push(s),
    onReset: () => resets.push(1),
  });
  return { ...ctx, t, out, statuses, resets };
}

describe("code-ide streaming PTY transport (SSE, resume by seq)", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("opens the stream from seq 0, writes chunks in order and never polls (no timers while idle)", async () => {
    const { api, last, t, out } = setup();
    await t.start("/repo");
    expect(api.create).toHaveBeenCalledWith("/repo");
    expect(api.stream).toHaveBeenCalledTimes(1);
    expect(last().after).toBe(0);
    last().handlers.onReady?.({ firstSeq: 1, latestSeq: 0, alive: true, exitCode: null });
    last().handlers.onChunk({ seq: 1, data: "\u001b[32mhello\u001b[0m " });
    last().handlers.onChunk({ seq: 2, data: "world" });
    expect(out.join("")).toBe("\u001b[32mhello\u001b[0m world");
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(api.poll).not.toHaveBeenCalled();
    expect(api.stream).toHaveBeenCalledTimes(1);
    await t.dispose();
  });

  it("disconnect → reconnects with the last seen seq and delivers exactly the missed output (no duplicates, no gaps)", async () => {
    const { api, streams, last, t, out } = setup();
    await t.start();
    last().handlers.onChunk({ seq: 1, data: "a" });
    last().handlers.onChunk({ seq: 2, data: "b" });
    last().handlers.onChunk({ seq: 3, data: "c" });
    last().handlers.onError({ fatal: false, error: "network down" });
    expect(streams[0]!.closed).toBe(true);
    await vi.advanceTimersByTimeAsync(PTY_STREAM.reconnectBaseMs);
    expect(api.stream).toHaveBeenCalledTimes(2);
    expect(last().after).toBe(3);
    // a server/proxy replaying an already seen chunk must not duplicate it
    last().handlers.onChunk({ seq: 3, data: "c" });
    last().handlers.onChunk({ seq: 4, data: "d" });
    last().handlers.onChunk({ seq: 5, data: "e" });
    expect(out.join("")).toBe("abcde");
    // chunks from the dead connection are ignored
    streams[0]!.handlers.onChunk({ seq: 6, data: "STALE" });
    expect(out.join("")).toBe("abcde");
    await t.dispose();
  });

  it("reconnect backoff is exponential, capped, and resets after a successful (re)connect", async () => {
    const { api, last, t } = setup();
    await t.start();
    const fail = () => last().handlers.onError({ fatal: false, error: "x" });
    const delays: number[] = [];
    for (let i = 0; i < 7; i += 1) {
      const before = api.stream.mock.calls.length;
      fail();
      let waited = 0;
      while (api.stream.mock.calls.length === before) {
        await vi.advanceTimersByTimeAsync(50);
        waited += 50;
      }
      delays.push(waited);
    }
    expect(delays[0]).toBe(PTY_STREAM.reconnectBaseMs);
    expect(delays[1]).toBe(PTY_STREAM.reconnectBaseMs * 2);
    expect(delays[2]).toBe(PTY_STREAM.reconnectBaseMs * 4);
    expect(Math.max(...delays)).toBe(PTY_STREAM.reconnectMaxMs);
    last().handlers.onReady?.({ firstSeq: 1, latestSeq: 0, alive: true, exitCode: null });
    const before = api.stream.mock.calls.length;
    fail();
    await vi.advanceTimersByTimeAsync(PTY_STREAM.reconnectBaseMs);
    expect(api.stream.mock.calls.length).toBe(before + 1);
    await t.dispose();
  });

  it("a `reset` (gap: resume point evicted from the ring buffer) clears the terminal and accepts the replay", async () => {
    const { last, t, out, resets } = setup();
    await t.start();
    last().handlers.onChunk({ seq: 1, data: "old" });
    last().handlers.onError({ fatal: false, error: "x" });
    await vi.advanceTimersByTimeAsync(PTY_STREAM.reconnectBaseMs);
    last().handlers.onReset({ firstSeq: 500, latestSeq: 501 });
    last().handlers.onChunk({ seq: 500, data: "X" });
    last().handlers.onChunk({ seq: 501, data: "Y" });
    expect(resets).toHaveLength(1);
    expect(out.join("")).toBe("oldXY");
    await t.dispose();
  });

  it("exit event reports the exit code and does not reconnect; fatal errors (404) stop too", async () => {
    const a = setup();
    await a.t.start();
    a.last().handlers.onChunk({ seq: 1, data: "bye" });
    a.last().handlers.onExit({ exitCode: 3 });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(a.api.stream).toHaveBeenCalledTimes(1);
    expect(a.statuses.at(-1)).toMatchObject({ alive: false, exitCode: 3 });
    await a.t.dispose();

    const b = setup();
    await b.t.start();
    b.last().handlers.onError({ fatal: true, error: "terminal_session_not_found" });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(b.api.stream).toHaveBeenCalledTimes(1);
    expect(b.statuses.at(-1)).toMatchObject({ alive: false, error: "terminal_session_not_found" });
    await b.t.dispose();
  });

  it("coalesces keystrokes of one frame into one write; interrupt sends SIGINT", async () => {
    const { api, t } = setup();
    await t.start();
    t.write("l");
    t.write("s");
    t.write("\r");
    await vi.advanceTimersByTimeAsync(PTY_STREAM.writeCoalesceMs);
    expect(api.write).toHaveBeenCalledTimes(1);
    expect(api.write).toHaveBeenCalledWith("s1", "ls\r");
    await t.interrupt();
    expect(api.signal).toHaveBeenCalledWith("s1", "SIGINT");
    await t.dispose();
  });

  it("resize is debounced, sends only the final size, and is ignored when unchanged or invalid", async () => {
    const { api, t } = setup({ cols: 80, rows: 24 });
    await t.start();
    t.resize(100, 30);
    t.resize(110, 31);
    t.resize(120, 32);
    await vi.advanceTimersByTimeAsync(PTY_STREAM.resizeDebounceMs - 1);
    expect(api.resize).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await flush();
    expect(api.resize).toHaveBeenCalledTimes(1);
    expect(api.resize).toHaveBeenCalledWith("s1", 120, 32);
    t.resize(120, 32);
    await vi.advanceTimersByTimeAsync(PTY_STREAM.resizeDebounceMs * 2);
    expect(api.resize).toHaveBeenCalledTimes(1);
    t.resize(0, 10);
    t.resize(Number.NaN, 10);
    await vi.advanceTimersByTimeAsync(PTY_STREAM.resizeDebounceMs * 2);
    expect(api.resize).toHaveBeenCalledTimes(1);
    // back to the server's original size is a real change
    t.resize(80, 24);
    await vi.advanceTimersByTimeAsync(PTY_STREAM.resizeDebounceMs);
    expect(api.resize).toHaveBeenLastCalledWith("s1", 80, 24);
    await t.dispose();
  });

  it("a size measured before the session exists is sent after start only if it differs from the created PTY", async () => {
    const same = setup({ cols: 80, rows: 24 });
    same.t.resize(80, 24);
    await same.t.start();
    await vi.advanceTimersByTimeAsync(PTY_STREAM.resizeDebounceMs * 2);
    expect(same.api.resize).not.toHaveBeenCalled();
    await same.t.dispose();

    const diff = setup({ cols: 80, rows: 24 });
    diff.t.resize(140, 40);
    await diff.t.start();
    await vi.advanceTimersByTimeAsync(PTY_STREAM.resizeDebounceMs * 2);
    expect(diff.api.resize).toHaveBeenCalledTimes(1);
    expect(diff.api.resize).toHaveBeenCalledWith("s1", 140, 40);
    await diff.t.dispose();
  });

  it("dispose aborts the stream, cancels a pending reconnect/resize, closes the session and leaves no timers", async () => {
    const { api, streams, last, t } = setup();
    await t.start();
    last().handlers.onError({ fatal: false, error: "x" });
    t.resize(99, 33);
    t.write("x");
    await t.dispose();
    expect(streams.every((s) => s.closed)).toBe(true);
    expect(api.close).toHaveBeenCalledWith("s1");
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(api.stream).toHaveBeenCalledTimes(1);
    expect(api.resize).not.toHaveBeenCalled();
  });
});

describe("code-ide PTY resize ordering (serialized + coalesced submissions)", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  /**
   * Server model: each resize request is applied when it is *processed*; request #1 is slow (its processing is held
   * until released), later ones are processed immediately. With concurrent submissions the server ends on the stale size.
   */
  function controlledServer() {
    const ctx = setup({ cols: 80, rows: 24 });
    let inFlight = 0;
    let maxInFlight = 0;
    const sent: number[] = [];
    let serverCols = 80;
    const held: Array<() => void> = [];
    ctx.api.resize.mockImplementation(async (_id: string, cols: number) => {
      sent.push(cols);
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      if (sent.length === 1) await new Promise<void>((resolve) => held.push(resolve));
      serverCols = cols;
      inFlight -= 1;
      return { ok: true };
    });
    return {
      ...ctx,
      sent,
      held,
      get serverCols() {
        return serverCols;
      },
      get maxInFlight() {
        return maxInFlight;
      },
    };
  }

  it("90 then 100: the second resize waits for the first, the server ends on 100", async () => {
    const s = controlledServer();
    await s.t.start();
    s.t.resize(90, 24);
    await vi.advanceTimersByTimeAsync(PTY_STREAM.resizeDebounceMs);
    expect(s.sent).toEqual([90]);
    s.t.resize(100, 24);
    await vi.advanceTimersByTimeAsync(PTY_STREAM.resizeDebounceMs * 3);
    // must not be submitted while the 90 request is still in flight
    expect(s.sent).toEqual([90]);
    s.held.shift()!();
    await vi.advanceTimersByTimeAsync(PTY_STREAM.resizeDebounceMs * 3);
    await flush();
    expect(s.sent).toEqual([90, 100]);
    expect(s.maxInFlight).toBe(1);
    expect(s.serverCols).toBe(100);
    await s.t.dispose();
  });

  it("burst 80→90→100 while a request is in flight: only the latest pending size is sent afterwards", async () => {
    const s = controlledServer();
    await s.t.start();
    s.t.resize(85, 24);
    await vi.advanceTimersByTimeAsync(PTY_STREAM.resizeDebounceMs);
    expect(s.sent).toEqual([85]);
    for (const cols of [80, 90, 100]) {
      s.t.resize(cols, 24);
      await vi.advanceTimersByTimeAsync(PTY_STREAM.resizeDebounceMs * 2);
    }
    expect(s.sent).toEqual([85]);
    s.held.shift()!();
    await vi.advanceTimersByTimeAsync(PTY_STREAM.resizeDebounceMs * 3);
    await flush();
    expect(s.sent).toEqual([85, 100]); // stale 80/90 dropped
    expect(s.maxInFlight).toBe(1);
    expect(s.serverCols).toBe(100);
    await s.t.dispose();
  });

  it("a pending size equal to the one just applied is skipped", async () => {
    const s = controlledServer();
    await s.t.start();
    s.t.resize(90, 24);
    await vi.advanceTimersByTimeAsync(PTY_STREAM.resizeDebounceMs);
    s.t.resize(100, 24);
    await vi.advanceTimersByTimeAsync(PTY_STREAM.resizeDebounceMs * 2);
    s.t.resize(90, 24); // user dragged back before the first one landed
    await vi.advanceTimersByTimeAsync(PTY_STREAM.resizeDebounceMs * 2);
    s.held.shift()!();
    await vi.advanceTimersByTimeAsync(PTY_STREAM.resizeDebounceMs * 3);
    await flush();
    expect(s.sent).toEqual([90]);
    expect(s.serverCols).toBe(90);
    await s.t.dispose();
  });
});
