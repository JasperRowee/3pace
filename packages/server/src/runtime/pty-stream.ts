/**
 * `GET /api/ide/terminal/sessions/:id/stream?after=<seq>` — Server-Sent Events output stream for a PTY session.
 *
 * Contract (each frame is `event: <name>\ndata: <json>\n\n`):
 *   - `ready`  {id, firstSeq, latestSeq, alive, exitCode, cols, rows}         — always first
 *   - `reset`  {firstSeq, latestSeq, requestedAfter}                          — `after` is not contiguous with the
 *                                                                                ring buffer: clear, then replay follows
 *   - `chunk`  {seq, stream, data} with `id: <seq>`                           — replay (seq > after) then live output
 *   - `exit`   {exitCode, closed}                                             — shell exited / session closed; stream ends
 * Resume: reconnect with `?after=<last seq seen>` (or the EventSource `Last-Event-ID` header) to receive exactly the
 * missed chunks. A `: ping` comment keeps idle connections alive. Listeners are detached on client disconnect.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { type TerminalOutputChunk, subscribeTerminalOutput } from "./pty-sessions.ts";

const STREAM_PATH = /^\/api\/ide\/terminal\/sessions\/([^/]+)\/stream$/;
const HEARTBEAT_MS = 15_000;

function resolveAfter(req: IncomingMessage, searchParams: URLSearchParams): number {
  const raw = searchParams.get("after") ?? searchParams.get("sinceSeq");
  const header = req.headers["last-event-id"];
  const candidate = raw ?? (typeof header === "string" ? header : null);
  const n = Number(candidate ?? "0");
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

function frame(event: string, data: unknown, id?: number): string {
  return `${id !== undefined ? `id: ${id}\n` : ""}event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

function chunkFrame(c: TerminalOutputChunk): string {
  return frame("chunk", { seq: c.seq, stream: c.stream, data: c.data }, c.seq);
}

/** Returns true when the request was handled (caller must stop routing). */
export function handleTerminalStreamRequest(
  req: IncomingMessage,
  res: ServerResponse,
  method: string,
  pathname: string,
  searchParams: URLSearchParams,
): boolean {
  if (method !== "GET") return false;
  const match = pathname.match(STREAM_PATH);
  if (!match?.[1]) return false;
  const id = decodeURIComponent(match[1]);
  const after = resolveAfter(req, searchParams);

  let cleaned = false;
  let heartbeat: ReturnType<typeof setInterval> | null = null;
  let unsubscribe: (() => void) | null = null;
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    if (heartbeat) clearInterval(heartbeat);
    heartbeat = null;
    unsubscribe?.();
    unsubscribe = null;
    try {
      if (!res.writableEnded) res.end();
    } catch {
      // socket already gone
    }
  };
  const send = (text: string) => {
    if (cleaned || res.writableEnded || res.destroyed) return cleanup();
    try {
      res.write(text);
    } catch {
      cleanup();
    }
  };

  // subscribe + head write happen in the same tick, so no live chunk can interleave with the replay.
  const sub = subscribeTerminalOutput(id, after, {
    onChunk: (c) => send(chunkFrame(c)),
    onExit: (info) => {
      send(frame("exit", info));
      cleanup();
    },
  });
  if (!sub.ok) {
    res.writeHead(sub.status, { "Content-Type": "application/json; charset=utf-8" });
    res.end(JSON.stringify({ ok: false, error: sub.error }));
    return true;
  }
  unsubscribe = sub.unsubscribe;

  res.writeHead(200, {
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-cache, no-transform",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no",
  });
  req.socket?.setNoDelay?.(true);
  req.on("close", cleanup);
  res.on("close", cleanup);
  res.on("error", cleanup);

  const { plan } = sub;
  send("retry: 1000\n\n");
  send(
    frame("ready", {
      id,
      firstSeq: plan.firstSeq,
      latestSeq: plan.latestSeq,
      alive: sub.alive,
      exitCode: sub.exitCode,
      cols: sub.cols,
      rows: sub.rows,
    }),
  );
  if (plan.reset) send(frame("reset", { firstSeq: plan.firstSeq, latestSeq: plan.latestSeq, requestedAfter: after }));
  for (const c of plan.chunks) send(chunkFrame(c));
  if (!sub.alive) {
    send(frame("exit", { exitCode: sub.exitCode, closed: false }));
    cleanup();
    return true;
  }

  heartbeat = setInterval(() => send(`: ping ${Date.now()}\n\n`), HEARTBEAT_MS);
  heartbeat.unref?.();
  return true;
}
