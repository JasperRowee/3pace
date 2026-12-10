/**
 * Built-in HTTP implementation of the PTY stream/resize calls (used when the host `PtyApi` does not supply them).
 * The stream is read with fetch + ReadableStream (not EventSource) so resume stays under our control (`after=<seq>`),
 * HTTP status is visible (404 = fatal) and `close()` aborts the request via AbortController.
 */
import type { PtyStreamHandle, PtyStreamHandlers } from "./ptyTransport.ts";

const DEFAULT_ORIGIN =
  typeof window !== "undefined" && window.location.protocol === "file:" ? "http://127.0.0.1:19300" : "";

type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

export interface PtyHttpDeps {
  fetchImpl?: FetchLike;
  origin?: string;
}

function sessionUrl(origin: string, sessionId: string, suffix: string): string {
  return `${origin}/api/ide/terminal/sessions/${encodeURIComponent(sessionId)}/${suffix}`;
}

function dispatchFrame(frame: string, handlers: PtyStreamHandlers): "exit" | void {
  let event = "message";
  const data: string[] = [];
  for (const line of frame.split("\n")) {
    if (line.startsWith("event:")) event = line.slice(6).trim();
    else if (line.startsWith("data:")) data.push(line.slice(5).replace(/^ /, ""));
  }
  if (!data.length) return; // comments (`: ping`) and `retry:` frames
  let payload: Record<string, unknown>;
  try {
    payload = JSON.parse(data.join("\n")) as Record<string, unknown>;
  } catch {
    return;
  }
  const num = (v: unknown, fallback = 0) => (typeof v === "number" ? v : fallback);
  const exitCode = typeof payload.exitCode === "number" ? payload.exitCode : null;
  switch (event) {
    case "ready":
      handlers.onReady?.({ firstSeq: num(payload.firstSeq), latestSeq: num(payload.latestSeq), alive: payload.alive !== false, exitCode });
      return;
    case "reset":
      handlers.onReset({ firstSeq: num(payload.firstSeq), latestSeq: num(payload.latestSeq) });
      return;
    case "chunk":
      if (typeof payload.data === "string") handlers.onChunk({ seq: num(payload.seq), data: payload.data });
      return;
    case "exit":
      handlers.onExit({ exitCode, ...(typeof payload.closed === "boolean" ? { closed: payload.closed } : {}) });
      return "exit";
  }
}

export function openPtyEventStream(
  sessionId: string,
  afterSeq: number,
  handlers: PtyStreamHandlers,
  deps: PtyHttpDeps = {},
): PtyStreamHandle {
  const fetchImpl = deps.fetchImpl ?? ((url, init) => fetch(url, init));
  const ctrl = new AbortController();
  let closed = false;
  const fail = (fatal: boolean, error: string) => {
    if (!closed) handlers.onError({ fatal, error });
    closed = true;
  };

  void (async () => {
    let res: Response;
    try {
      res = await fetchImpl(`${sessionUrl(deps.origin ?? DEFAULT_ORIGIN, sessionId, "stream")}?after=${afterSeq}`, {
        headers: { Accept: "text/event-stream" },
        cache: "no-store",
        signal: ctrl.signal,
      });
    } catch (err) {
      return fail(false, err instanceof Error ? err.message : "终端连接中断");
    }
    if (!res.ok || !res.body) {
      let error = `终端连接中断 (HTTP ${res.status})`;
      try {
        const body = (await res.json()) as { error?: string };
        if (body?.error) error = body.error;
      } catch {
        // non-JSON error body
      }
      return fail(res.status === 404, error);
    }
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = "";
    try {
      while (!closed) {
        const { value, done } = await reader.read();
        if (done || closed) break;
        buf += decoder.decode(value, { stream: true }).replace(/\r\n?/g, "\n");
        let idx: number;
        while (!closed && (idx = buf.indexOf("\n\n")) >= 0) {
          const frame = buf.slice(0, idx);
          buf = buf.slice(idx + 2);
          if (dispatchFrame(frame, handlers) === "exit") closed = true;
        }
      }
    } catch (err) {
      return fail(false, err instanceof Error ? err.message : "终端连接中断");
    }
    fail(false, "终端输出流已断开");
  })();

  return {
    close: () => {
      closed = true;
      ctrl.abort();
    },
  };
}

export async function resizePtySession(
  sessionId: string,
  cols: number,
  rows: number,
  deps: PtyHttpDeps = {},
): Promise<{ ok: boolean; error?: string }> {
  const fetchImpl = deps.fetchImpl ?? ((url, init) => fetch(url, init));
  try {
    const res = await fetchImpl(sessionUrl(deps.origin ?? DEFAULT_ORIGIN, sessionId, "resize"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ cols, rows }),
    });
    const body = (await res.json().catch(() => null)) as { ok?: boolean; error?: string } | null;
    if (res.ok && body?.ok !== false) return { ok: true };
    return { ok: false, error: body?.error ?? `调整终端尺寸失败 (HTTP ${res.status})` };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "调整终端尺寸失败" };
  }
}
