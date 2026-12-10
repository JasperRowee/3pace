import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type RunningThreePaceServer, startThreePaceServer } from "../index.ts";
import {
  type TerminalOutputChunk,
  closeTerminalSession,
  getTerminalStreamListenerCount,
  planTerminalReplay,
} from "../runtime/pty-sessions.ts";

interface SseEvent {
  event: string;
  id?: string;
  data: Record<string, unknown>;
}

/** Minimal SSE reader over fetch; `stop` decides when to disconnect (abort) the client. */
async function readTerminalStream(
  url: string,
  stop: (events: SseEvent[]) => boolean,
  opts: { headers?: Record<string, string>; timeoutMs?: number; onOpen?: () => Promise<void> } = {},
): Promise<{ status: number; contentType: string; events: SseEvent[] }> {
  const ctrl = new AbortController();
  const res = await fetch(url, { signal: ctrl.signal, headers: { accept: "text/event-stream", ...(opts.headers ?? {}) } });
  const contentType = res.headers.get("content-type") ?? "";
  if (!contentType.includes("text/event-stream")) {
    await res.text();
    return { status: res.status, contentType, events: [] };
  }
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  const events: SseEvent[] = [];
  let buf = "";
  const deadline = Date.now() + (opts.timeoutMs ?? 8000);
  let opened = false;
  try {
    while (Date.now() < deadline) {
      const timeout = new Promise<{ done: true; value: undefined }>((r) =>
        setTimeout(() => r({ done: true, value: undefined }), Math.max(1, deadline - Date.now())),
      );
      const { value, done } = await Promise.race([reader.read(), timeout]);
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      let idx: number;
      while ((idx = buf.indexOf("\n\n")) >= 0) {
        const frame = buf.slice(0, idx);
        buf = buf.slice(idx + 2);
        let event = "message";
        let id: string | undefined;
        const dataLines: string[] = [];
        for (const line of frame.split("\n")) {
          if (line.startsWith("event:")) event = line.slice(6).trim();
          else if (line.startsWith("id:")) id = line.slice(3).trim();
          else if (line.startsWith("data:")) dataLines.push(line.slice(5).trim());
        }
        if (!dataLines.length) continue;
        events.push({ event, ...(id !== undefined ? { id } : {}), data: JSON.parse(dataLines.join("\n")) });
      }
      if (!opened && events.some((e) => e.event === "ready")) {
        opened = true;
        await opts.onOpen?.();
      }
      if (stop(events)) break;
    }
  } finally {
    ctrl.abort();
  }
  return { status: res.status, contentType, events };
}

function chunkText(events: SseEvent[]): string {
  return events
    .filter((e) => e.event === "chunk")
    .map((e) => String(e.data.data))
    .join("");
}
function chunkSeqs(events: SseEvent[]): number[] {
  return events.filter((e) => e.event === "chunk").map((e) => Number(e.data.seq));
}

async function waitFor(cond: () => boolean, timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!cond()) {
    if (Date.now() > deadline) throw new Error("waitFor timeout");
    await new Promise((r) => setTimeout(r, 20));
  }
}

describe("code-ide PTY replay planner (ring buffer resume)", () => {
  const mk = (from: number, to: number): TerminalOutputChunk[] =>
    Array.from({ length: to - from + 1 }, (_, i) => ({ seq: from + i, stream: "stdout" as const, data: `c${from + i}`, at: 0 }));

  it("returns exactly the chunks after `after` with no gap marker when still buffered", () => {
    const plan = planTerminalReplay(mk(1, 10), 10, 6);
    expect(plan.reset).toBe(false);
    expect(plan.chunks.map((c) => c.seq)).toEqual([7, 8, 9, 10]);
  });

  it("first connect (after=0) replays everything buffered without a reset even if old chunks were evicted", () => {
    const plan = planTerminalReplay(mk(40, 50), 50, 0);
    expect(plan.reset).toBe(false);
    expect(plan.chunks.map((c) => c.seq)).toEqual(mk(40, 50).map((c) => c.seq));
  });

  it("signals a reset (gap) when `after` is older than the ring buffer, then replays what is available", () => {
    const plan = planTerminalReplay(mk(40, 50), 50, 20);
    expect(plan.reset).toBe(true);
    expect(plan.firstSeq).toBe(40);
    expect(plan.chunks.map((c) => c.seq)).toEqual(mk(40, 50).map((c) => c.seq));
  });

  it("no reset when `after` is exactly the seq right before the oldest buffered chunk", () => {
    const plan = planTerminalReplay(mk(40, 50), 50, 39);
    expect(plan.reset).toBe(false);
    expect(plan.chunks[0]?.seq).toBe(40);
  });

  it("signals a reset when the client claims to be ahead of the server", () => {
    const plan = planTerminalReplay(mk(1, 5), 5, 99);
    expect(plan.reset).toBe(true);
    expect(plan.chunks.map((c) => c.seq)).toEqual([1, 2, 3, 4, 5]);
  });
});

describe("code-ide PTY streaming + resize HTTP endpoints", () => {
  let dataDir: string;
  let srv: RunningThreePaceServer;
  let base: string;
  const prevTestMode = process.env.THREE_PACE_TEST_MODE;
  const prevAutoResume = process.env.THREE_PACE_DISABLE_AUTO_RESUME;

  beforeAll(async () => {
    process.env.THREE_PACE_TEST_MODE = "1";
    process.env.THREE_PACE_DISABLE_AUTO_RESUME = "1";
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "3pace-pty-stream-"));
    srv = await startThreePaceServer({ port: 0, host: "127.0.0.1", dataDir });
    base = `http://127.0.0.1:${srv.port}`;
  });

  afterAll(async () => {
    await srv.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
    if (prevTestMode === undefined) delete process.env.THREE_PACE_TEST_MODE;
    else process.env.THREE_PACE_TEST_MODE = prevTestMode;
    if (prevAutoResume === undefined) delete process.env.THREE_PACE_DISABLE_AUTO_RESUME;
    else process.env.THREE_PACE_DISABLE_AUTO_RESUME = prevAutoResume;
  });

  async function createSession(): Promise<string> {
    const res = await fetch(`${base}/api/ide/terminal/sessions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ cwd: dataDir, cols: 80, rows: 24 }),
    });
    const body = (await res.json()) as { ok: boolean; id: string };
    expect(body.ok).toBe(true);
    return body.id;
  }
  async function write(id: string, data: string): Promise<void> {
    const res = await fetch(`${base}/api/ide/terminal/sessions/${id}/write`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ data }),
    });
    expect(res.status).toBe(200);
  }
  async function resize(id: string, payload: unknown): Promise<{ status: number; body: Record<string, unknown> }> {
    const res = await fetch(`${base}/api/ide/terminal/sessions/${id}/resize`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    });
    return { status: res.status, body: (await res.json()) as Record<string, unknown> };
  }

  it("GET /stream is text/event-stream; every chunk carries a monotonically increasing seq as SSE id", async () => {
    const id = await createSession();
    const r = await readTerminalStream(
      `${base}/api/ide/terminal/sessions/${id}/stream?after=0`,
      (evts) => chunkText(evts).includes("STREAM_ONE_OK"),
      { onOpen: () => write(id, "echo STREAM_ONE_$((40-40))K | tr 0 O\r") },
    );
    expect(r.status).toBe(200);
    expect(r.contentType).toContain("text/event-stream");
    expect(r.events[0]?.event).toBe("ready");
    const seqs = chunkSeqs(r.events);
    expect(seqs.length).toBeGreaterThan(0);
    for (let i = 1; i < seqs.length; i += 1) expect(seqs[i]).toBe(seqs[i - 1]! + 1);
    for (const e of r.events.filter((x) => x.event === "chunk")) expect(e.id).toBe(String(e.data.seq));
    expect(chunkText(r.events)).toContain("STREAM_ONE_OK");
    closeTerminalSession(id);
  });

  it("disconnect + resume with ?after=<lastSeq> yields exactly the missed output: no duplicates, no gaps", async () => {
    const id = await createSession();
    const first = await readTerminalStream(
      `${base}/api/ide/terminal/sessions/${id}/stream?after=0`,
      (evts) => chunkText(evts).includes("PART_A_DONE"),
      { onOpen: () => write(id, "echo PART_A_$((1-1))DONE | tr 0 _ | sed s/__/_/\r") },
    );
    const firstSeqs = chunkSeqs(first.events);
    const lastSeq = firstSeqs.at(-1)!;
    // client is disconnected now — the listener must be released
    await waitFor(() => getTerminalStreamListenerCount(id) === 0);
    // output produced while nobody is listening
    await write(id, "echo MISSED_$((2+3))_WHILE_OFFLINE\r");
    await new Promise((r) => setTimeout(r, 600));

    const resumed = await readTerminalStream(
      `${base}/api/ide/terminal/sessions/${id}/stream?after=${lastSeq}`,
      (evts) => chunkText(evts).includes("MISSED_5_WHILE_OFFLINE"),
    );
    const resumedSeqs = chunkSeqs(resumed.events);
    expect(resumed.events.some((e) => e.event === "reset")).toBe(false);
    expect(resumedSeqs[0]).toBe(lastSeq + 1);
    for (let i = 1; i < resumedSeqs.length; i += 1) expect(resumedSeqs[i]).toBe(resumedSeqs[i - 1]! + 1);
    expect(resumedSeqs.some((s) => firstSeqs.includes(s))).toBe(false);
    expect(chunkText(resumed.events)).toContain("MISSED_5_WHILE_OFFLINE");
    expect(chunkText(resumed.events)).not.toContain("PART_A");

    // Last-Event-ID (EventSource-native resume) is honoured as well
    const viaHeader = await readTerminalStream(
      `${base}/api/ide/terminal/sessions/${id}/stream`,
      (evts) => evts.some((e) => e.event === "ready"),
      { headers: { "last-event-id": String(resumedSeqs.at(-1)) } },
    );
    expect(chunkSeqs(viaHeader.events).every((s) => s > resumedSeqs.at(-1)!)).toBe(true);
    closeTerminalSession(id);
  });

  it("stream emits `exit` and ends when the shell exits; unknown session → 404", async () => {
    const id = await createSession();
    const r = await readTerminalStream(
      `${base}/api/ide/terminal/sessions/${id}/stream?after=0`,
      (evts) => evts.some((e) => e.event === "exit"),
      { onOpen: () => write(id, "exit 3\r") },
    );
    const exit = r.events.find((e) => e.event === "exit");
    expect(exit).toBeTruthy();
    await waitFor(() => getTerminalStreamListenerCount(id) === 0);
    closeTerminalSession(id);

    const missing = await fetch(`${base}/api/ide/terminal/sessions/pty_doesnotexist/stream?after=0`);
    expect(missing.status).toBe(404);
  });

  it("POST /resize validates bounds, 404s unknown sessions, and really resizes the running PTY", async () => {
    expect((await resize("pty_doesnotexist", { cols: 100, rows: 40 })).status).toBe(404);
    const id = await createSession();
    expect((await resize(id, { cols: 1, rows: 40 })).status).toBe(400);
    expect((await resize(id, { cols: 100, rows: 1001 })).status).toBe(400);
    expect((await resize(id, { cols: "wide", rows: 40 })).status).toBe(400);
    expect((await resize(id, { cols: 10.5, rows: 40 })).status).toBe(400);

    const ok = await resize(id, { cols: 101, rows: 37 });
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ ok: true, cols: 101, rows: 37 });
    const list = (await (await fetch(`${base}/api/ide/terminal/sessions`)).json()) as {
      sessions: Array<{ id: string; cols: number; rows: number }>;
    };
    expect(list.sessions.find((s) => s.id === id)).toMatchObject({ cols: 101, rows: 37 });

    if (ok.body.applied === true) {
      // python pty bridge present: the kernel winsize must follow
      const r = await readTerminalStream(
        `${base}/api/ide/terminal/sessions/${id}/stream?after=0`,
        (evts) => chunkText(evts).includes("37 101"),
        { onOpen: () => write(id, "stty size\r") },
      );
      expect(chunkText(r.events)).toContain("37 101");
    }
    closeTerminalSession(id);
  });
});
