/**
 * Shared, bounded headless-Chrome + CDP layer for the real-viewport scripts
 * (scripts/editor-shell-viewport.mjs, src/views/docs/files/viewport/file-center-viewport.mjs).
 *
 * Every wait is bounded, so a hung / crashed Chrome fails the run with a diagnostic instead of blocking forever:
 *   - Chrome exiting before it opens the DevTools port → immediate rejection with exit code + stderr tail;
 *   - DevToolsActivePort never appearing → start timeout (stderr tail included);
 *   - GET /json/list discovery → request timeout (aborted), stderr tail included;
 *   - WebSocket connect → timeout;
 *   - each CDP command → per-command timeout naming the method;
 *   - socket close / error → all pending commands reject at once, later sends fail fast.
 * Headless Chrome always runs with --use-mock-keychain --password-store=basic: never a macOS keychain prompt.
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

export const DEFAULT_CDP_TIMEOUT_MS = Number(process.env.VIEWPORT_CDP_TIMEOUT_MS) || 15_000;
export const DEFAULT_CHROME_START_TIMEOUT_MS = Number(process.env.VIEWPORT_CHROME_START_TIMEOUT_MS) || 30_000;
const STDERR_TAIL_CHARS = 4000;

/** Base flags for every headless launch. The keychain flags are mandatory (no Safe Storage prompt / stall). */
export const CHROME_HEADLESS_ARGS = Object.freeze([
  "--headless=new",
  "--disable-gpu",
  "--no-first-run",
  "--no-default-browser-check",
  "--use-mock-keychain",
  "--password-store=basic",
]);

export function withTimeout(promise, ms, what) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`CDP timeout after ${ms}ms: ${what}`)), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

export class Cdp {
  constructor(ws, { timeoutMs = DEFAULT_CDP_TIMEOUT_MS } = {}) {
    this.ws = ws;
    this.timeoutMs = timeoutMs;
    this.id = 0;
    this.pending = new Map();
    this.listeners = [];
    this.closedReason = null;
    ws.addEventListener("message", (ev) => {
      let msg;
      try {
        msg = JSON.parse(ev.data);
      } catch {
        return;
      }
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject, method } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        msg.error ? reject(new Error(`CDP ${method} failed: ${msg.error.message}`)) : resolve(msg.result);
      } else if (msg.method) {
        for (const l of this.listeners) l(msg);
      }
    });
    const failAll = (why) => {
      this.closedReason ??= why;
      for (const [, p] of this.pending) p.reject(new Error(`CDP ${p.method} aborted: ${why}`));
      this.pending.clear();
    };
    ws.addEventListener("close", (ev) => failAll(`websocket closed (code ${ev?.code ?? "?"}; Chrome exited?)`));
    ws.addEventListener("error", () => failAll("websocket error (connection closed)"));
  }

  static async connect(url, { timeoutMs = DEFAULT_CDP_TIMEOUT_MS } = {}) {
    const ws = new WebSocket(url);
    try {
      await withTimeout(
        new Promise((resolve, reject) => {
          ws.addEventListener("open", resolve, { once: true });
          ws.addEventListener("error", () => reject(new Error(`CDP websocket error connecting ${url}`)), { once: true });
          ws.addEventListener("close", () => reject(new Error(`CDP websocket closed while connecting ${url}`)), { once: true });
        }),
        timeoutMs,
        `connect ${url}`,
      );
    } catch (err) {
      try {
        ws.close();
      } catch {
        /* ignore */
      }
      throw err;
    }
    return new Cdp(ws, { timeoutMs });
  }

  send(method, params = {}, { timeoutMs = this.timeoutMs } = {}) {
    if (this.closedReason || this.ws.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error(`CDP ${method} not sent: ${this.closedReason ?? "websocket not open (closed)"}`));
    }
    const id = ++this.id;
    const p = new Promise((resolve, reject) => this.pending.set(id, { resolve, reject, method }));
    try {
      this.ws.send(JSON.stringify({ id, method, params }));
    } catch (err) {
      this.pending.delete(id);
      return Promise.reject(new Error(`CDP ${method} not sent: ${err instanceof Error ? err.message : err}`));
    }
    return withTimeout(p, timeoutMs, method).catch((err) => {
      this.pending.delete(id);
      throw err;
    });
  }

  on(fn) {
    this.listeners.push(fn);
  }

  async eval(fn, ...args) {
    const r = await this.send("Runtime.evaluate", {
      expression: `(${fn.toString()})(...${JSON.stringify(args)})`,
      awaitPromise: true,
      returnByValue: true,
    });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
    return r.result.value;
  }

  close() {
    try {
      this.ws.close();
    } catch {
      /* ignore */
    }
  }
}

/** GET /json/list with an aborting timeout; resolves the first page target. */
export async function discoverPageTarget(port, { timeoutMs = DEFAULT_CDP_TIMEOUT_MS } = {}) {
  const url = `http://127.0.0.1:${port}/json/list`;
  const ctrl = new AbortController();
  const fetchJson = (async () => {
    const res = await fetch(url, { signal: ctrl.signal });
    if (!res.ok) throw new Error(`GET /json/list -> HTTP ${res.status}`);
    return res.json();
  })();
  let targets;
  try {
    targets = await withTimeout(fetchJson, timeoutMs, `GET ${url}`);
  } finally {
    ctrl.abort();
    fetchJson.catch(() => {});
  }
  const page = Array.isArray(targets) ? targets.find((t) => t.type === "page") : null;
  if (!page?.webSocketDebuggerUrl) throw new Error("no page target exposed by Chrome");
  return page;
}

/**
 * Launch headless Chrome on a throwaway profile and connect to its first page target.
 * `onProcess(proc)` is called right after spawn so the caller can register cleanup even if launch fails.
 */
export async function launchChrome({
  bin,
  profileDir,
  extraArgs = [],
  timeoutMs = DEFAULT_CDP_TIMEOUT_MS,
  startTimeoutMs = DEFAULT_CHROME_START_TIMEOUT_MS,
  onProcess,
}) {
  fs.mkdirSync(profileDir, { recursive: true });
  const args = [...CHROME_HEADLESS_ARGS, ...extraArgs, "--remote-debugging-port=0", `--user-data-dir=${profileDir}`, "about:blank"];
  const proc = spawn(bin, args, { stdio: ["ignore", "ignore", "pipe"] });
  onProcess?.(proc);
  // Chrome's stderr tail is the only clue when it dies or never opens the debug port.
  let stderrTail = "";
  proc.stderr.on("data", (b) => {
    stderrTail = (stderrTail + b.toString()).slice(-STDERR_TAIL_CHARS);
  });
  let exited = null;
  let spawnError = null;
  proc.on("exit", (code, signal) => {
    exited = { code, signal };
  });
  proc.on("error", (err) => {
    spawnError = err;
  });
  const fail = (why) => {
    const status = spawnError
      ? ` (spawn failed: ${spawnError.message})`
      : exited
        ? ` (Chrome exited code=${exited.code} signal=${exited.signal})`
        : "";
    return new Error(`${why}${status}\n--- chrome stderr (tail) ---\n${stderrTail.trim() || "(empty)"}`);
  };
  const portFile = path.join(profileDir, "DevToolsActivePort");
  const deadline = Date.now() + startTimeoutMs;
  let port = "";
  for (;;) {
    if (fs.existsSync(portFile)) {
      [port] = fs.readFileSync(portFile, "utf8").split("\n");
      if (port.trim()) break;
    }
    if (exited || spawnError) {
      await new Promise((r) => setTimeout(r, 50)); // let the last stderr chunk land
      throw fail("Chrome exited before opening the DevTools port");
    }
    if (Date.now() > deadline) throw fail(`Chrome did not open DevToolsActivePort within ${startTimeoutMs}ms`);
    await new Promise((r) => setTimeout(r, 50));
  }
  let page;
  try {
    page = await discoverPageTarget(port.trim(), { timeoutMs });
  } catch (err) {
    throw fail(`CDP target discovery failed: ${err instanceof Error ? err.message : err}`);
  }
  try {
    return await Cdp.connect(page.webSocketDebuggerUrl, { timeoutMs });
  } catch (err) {
    throw fail(`CDP connect failed: ${err instanceof Error ? err.message : err}`);
  }
}
