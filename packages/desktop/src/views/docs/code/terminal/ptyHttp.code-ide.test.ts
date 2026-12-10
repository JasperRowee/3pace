import { describe, expect, it, vi } from "vitest";
import { openPtyEventStream, resizePtySession } from "./ptyHttp.ts";
import type { PtyStreamHandlers } from "./ptyTransport.ts";

function sseResponse(parts: string[], opts: { status?: number; keepOpen?: boolean } = {}) {
  const enc = new TextEncoder();
  let ctrl!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({
    start(c) {
      ctrl = c;
      for (const p of parts) c.enqueue(enc.encode(p));
      if (!opts.keepOpen) c.close();
    },
  });
  return {
    response: new Response(body, { status: opts.status ?? 200, headers: { "content-type": "text/event-stream" } }),
    push: (p: string) => ctrl.enqueue(enc.encode(p)),
  };
}

function recorder() {
  const log: Array<[string, unknown]> = [];
  const handlers: PtyStreamHandlers = {
    onReady: (i) => log.push(["ready", i]),
    onChunk: (c) => log.push(["chunk", c]),
    onReset: (i) => log.push(["reset", i]),
    onExit: (i) => log.push(["exit", i]),
    onError: (e) => log.push(["error", e]),
  };
  return { log, handlers };
}

async function tick(n = 20) {
  for (let i = 0; i < n; i += 1) await new Promise((r) => setTimeout(r, 0));
}

describe("code-ide PTY HTTP stream client", () => {
  it("requests /stream?after=<seq> as SSE and dispatches ready/reset/chunk/exit, even with frames split across reads", async () => {
    const { response } = sseResponse([
      "retry: 1000\n\n",
      'event: ready\ndata: {"firstSeq":7,"latestSeq":9,"alive":true,"exitCode":null}\n\n',
      'event: reset\ndata: {"firstSeq":7,"latestSeq":9}\n\n',
      'id: 8\nevent: chunk\ndata: {"seq":8,"stream":"stdout","da',
      'ta":"he\\u001b[1mllo"}\n\nid: 9\nevent: chunk\ndata: {"seq":9,"data":"!"}\n\n',
      ": ping 1\n\n",
      'event: exit\ndata: {"exitCode":0,"closed":false}\n\n',
    ]);
    const fetchImpl = vi.fn(async () => response);
    const { log, handlers } = recorder();
    openPtyEventStream("pty 1", 5, handlers, { fetchImpl, origin: "http://x" });
    await tick();
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("http://x/api/ide/terminal/sessions/pty%201/stream?after=5");
    expect((init.headers as Record<string, string>).Accept).toBe("text/event-stream");
    expect(log).toEqual([
      ["ready", { firstSeq: 7, latestSeq: 9, alive: true, exitCode: null }],
      ["reset", { firstSeq: 7, latestSeq: 9 }],
      ["chunk", { seq: 8, data: "he\u001b[1mllo" }],
      ["chunk", { seq: 9, data: "!" }],
      ["exit", { exitCode: 0, closed: false }],
    ]);
  });

  it("404 is fatal, other HTTP errors and a stream ending without `exit` are retryable", async () => {
    const r404 = recorder();
    openPtyEventStream("s", 0, r404.handlers, {
      fetchImpl: async () => new Response(JSON.stringify({ ok: false, error: "terminal_session_not_found" }), { status: 404 }),
    });
    await tick();
    expect(r404.log).toEqual([["error", { fatal: true, error: "terminal_session_not_found" }]]);

    const r500 = recorder();
    openPtyEventStream("s", 0, r500.handlers, { fetchImpl: async () => new Response("boom", { status: 502 }) });
    await tick();
    expect(r500.log[0]?.[0]).toBe("error");
    expect((r500.log[0]?.[1] as { fatal: boolean }).fatal).toBe(false);

    const dropped = recorder();
    const { response } = sseResponse(['id: 1\nevent: chunk\ndata: {"seq":1,"data":"a"}\n\n']);
    openPtyEventStream("s", 0, dropped.handlers, { fetchImpl: async () => response });
    await tick();
    expect(dropped.log.map((e) => e[0])).toEqual(["chunk", "error"]);
    expect((dropped.log[1]?.[1] as { fatal: boolean }).fatal).toBe(false);

    const offline = recorder();
    openPtyEventStream("s", 0, offline.handlers, { fetchImpl: async () => Promise.reject(new TypeError("Failed to fetch")) });
    await tick();
    expect(offline.log).toEqual([["error", { fatal: false, error: "Failed to fetch" }]]);
  });

  it("close() aborts the request (AbortController) and silences all further callbacks", async () => {
    const { response, push } = sseResponse([], { keepOpen: true });
    let signal: AbortSignal | undefined;
    const { log, handlers } = recorder();
    const handle = openPtyEventStream("s", 0, handlers, {
      fetchImpl: async (_u: string, init?: RequestInit) => {
        signal = init?.signal ?? undefined;
        return response;
      },
    });
    await tick();
    push('id: 1\nevent: chunk\ndata: {"seq":1,"data":"a"}\n\n');
    await tick();
    handle.close();
    expect(signal?.aborted).toBe(true);
    await tick();
    expect(log).toEqual([["chunk", { seq: 1, data: "a" }]]);
  });

  it("resizePtySession POSTs {cols, rows} to /resize", async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ ok: true, cols: 90, rows: 30 }), { status: 200 }));
    const res = await resizePtySession("s1", 90, 30, { fetchImpl, origin: "" });
    expect(res.ok).toBe(true);
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/api/ide/terminal/sessions/s1/resize");
    expect(init.method).toBe("POST");
    expect(JSON.parse(String(init.body))).toEqual({ cols: 90, rows: 30 });
    const bad = await resizePtySession("s1", 1, 30, {
      fetchImpl: async () => new Response(JSON.stringify({ ok: false, error: "out of range" }), { status: 400 }),
    });
    expect(bad).toEqual({ ok: false, error: "out of range" });
  });
});
