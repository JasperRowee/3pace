/**
 * Shared headless-Chrome / CDP harness for the real-browser viewport checks (scripts/editor-shell-viewport.mjs,
 * src/views/docs/pdf/viewport/pdf-viewport.mjs). Never hangs, always says why:
 *  - bounded WebSocket connect, per-request timeouts, page-target discovery timeout;
 *  - on socket close every pending request is rejected and its timer cleared;
 *  - if Chrome exits after the CDP connection is up, every pending request is rejected with the exit
 *    code=/signal=, the stderr tail and its CDP method, and every later request fails at once the same way;
 *  - Chrome's exit code / signal and the tail of its stderr are kept and attached to every launch error;
 *  - every launch is headless with a throwaway profile and --use-mock-keychain --password-store=basic, so an
 *    isolated HOME never triggers a macOS keychain prompt.
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

export const HEADLESS_CHROME_ARGS = Object.freeze([
  "--headless=new",
  "--disable-gpu",
  "--no-first-run",
  "--no-default-browser-check",
  "--use-mock-keychain",
  "--password-store=basic",
  "--remote-debugging-port=0",
]);

const STDERR_TAIL = 4000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export class Cdp {
  constructor(ws, opts = {}) {
    this.ws = ws;
    this.id = 0;
    this.pending = new Map();
    this.listeners = [];
    this.closed = false;
    this.closedReason = null;
    this.closing = null;
    this.explainClose = opts.explainClose ?? null;
    this.requestTimeoutMs = opts.requestTimeoutMs ?? 30_000;
    ws.addEventListener("message", (ev) => {
      let msg;
      try {
        msg = JSON.parse(typeof ev.data === "string" ? ev.data : String(ev.data));
      } catch {
        return;
      }
      if (msg.id && this.pending.has(msg.id)) {
        const p = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        clearTimeout(p.timer);
        msg.error ? p.reject(new Error(`${p.method}: ${msg.error.message}`)) : p.resolve(msg.result);
      } else if (msg.method) {
        for (const l of this.listeners) l(msg);
      }
    });
    const onGone = () => {
      if (this.closed || this.closing) return;
      // give the owner a moment to explain the drop (e.g. Chrome's exit code + stderr) before failing everyone
      this.closing = Promise.resolve(this.explainClose ? this.explainClose() : null)
        .catch(() => null)
        .then((why) => {
          this.abort(why || "CDP socket closed");
          return this.closedReason;
        });
    };
    ws.addEventListener("close", onGone);
    ws.addEventListener("error", onGone);
  }

  /** Fail every pending request (and every later one) with `reason`. The first reason wins. */
  abort(reason) {
    this.#failAll(reason);
  }

  #failAll(reason) {
    if (this.closed) return;
    this.closed = true;
    this.closedReason = reason;
    for (const [, p] of this.pending) {
      clearTimeout(p.timer);
      p.reject(new Error(`${p.method}: ${reason}`));
    }
    this.pending.clear();
  }

  static async connect(url, opts = {}) {
    const timeoutMs = opts.connectTimeoutMs ?? 10_000;
    const ws = new WebSocket(url);
    await new Promise((resolve, reject) => {
      let settled = false;
      const settle = (fn) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        fn();
      };
      const timer = setTimeout(() => {
        settle(() => reject(new Error(`CDP connect to ${url} timed out after ${timeoutMs}ms`)));
        try {
          ws.close();
        } catch {}
      }, timeoutMs);
      ws.addEventListener("open", () => settle(resolve), { once: true });
      ws.addEventListener("error", () => settle(() => reject(new Error(`CDP connect to ${url} failed`))), { once: true });
    });
    return new Cdp(ws, opts);
  }

  pendingCount() {
    return this.pending.size;
  }

  send(method, params = {}, timeoutMs = this.requestTimeoutMs) {
    if (this.closed) return Promise.reject(new Error(`${method}: ${this.closedReason}`));
    if (this.closing) return this.closing.then((reason) => Promise.reject(new Error(`${method}: ${reason}`)));
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`${method} timed out after ${timeoutMs}ms`));
      }, timeoutMs);
      this.pending.set(id, { method, resolve, reject, timer });
      try {
        this.ws.send(JSON.stringify({ id, method, params }));
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(err);
      }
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
    } catch {}
    this.#failAll("CDP socket closed");
  }
}

/** Render a failure from the harness (or anything else) for a viewport script's error output. */
export function formatHarnessError(err) {
  if (!(err instanceof Error)) return String(err);
  const stack = err.stack ?? "";
  return stack.includes(err.message) ? stack : `${err.message}\n${stack}`;
}

function describeExit(exit) {
  if (!exit) return "chrome still running";
  return `code=${exit.code ?? "null"}, signal=${exit.signal ?? "null"}${exit.error ? `, ${exit.error}` : ""}`;
}

async function fetchJson(url, timeoutMs) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: ctl.signal });
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Launch headless Chrome on a throwaway profile and attach to its first page target.
 * Resolves `{ cdp, proc, diagnostics, close }`; rejects with exit code + stderr tail on any failure.
 */
export async function launchHeadlessChrome({
  bin,
  profileDir,
  extraArgs = [],
  startTimeoutMs = 30_000,
  discoveryTimeoutMs = 10_000,
  connectTimeoutMs = 10_000,
  requestTimeoutMs = 30_000,
}) {
  fs.mkdirSync(profileDir, { recursive: true });
  // own process group: Chrome's helpers (GPU / crashpad / utility) die with it instead of outliving the main
  // process and writing into the profile while the caller removes it (ENOTEMPTY)
  const proc = spawn(bin, [...HEADLESS_CHROME_ARGS, `--user-data-dir=${profileDir}`, ...extraArgs, "about:blank"], {
    stdio: ["ignore", "ignore", "pipe"],
    detached: true,
  });
  let stderr = "";
  let exit = null;
  let stdioClosed = false;
  proc.stderr.on("data", (d) => {
    stderr = (stderr + d.toString()).slice(-STDERR_TAIL);
  });
  const stdioDone = new Promise((resolve) =>
    proc.on("close", () => {
      stdioClosed = true;
      resolve();
    }),
  );
  const exited = new Promise((resolve) => {
    proc.on("exit", (code, signal) => {
      exit = { code, signal };
      resolve(exit);
    });
    proc.on("error", (err) => {
      exit = { code: null, signal: null, error: err.message };
      resolve(exit);
    });
  });
  const diagnostics = () => ({ exit, stderr: stderr.trim() });
  const kill = () => {
    // always the whole group: even after the main process exited, helpers may still be alive
    try {
      if (proc.pid) process.kill(-proc.pid, "SIGKILL");
    } catch {
      if (exit === null) {
        try {
          proc.kill("SIGKILL");
        } catch {}
      }
    }
  };
  const fail = async (what) => {
    kill();
    await Promise.race([exited, sleep(1000)]);
    await Promise.race([stdioDone, sleep(500)]); // let the stderr pipe drain (helpers gone → pipe closes)
    const d = diagnostics();
    const ex = d.exit ? ` (chrome exited with code ${d.exit.code ?? "null"}${d.exit.signal ? `, signal ${d.exit.signal}` : ""}${d.exit.error ? `, ${d.exit.error}` : ""})` : "";
    return new Error(`${what}${ex}${d.stderr ? `\n--- chrome stderr ---\n${d.stderr}` : ""}`);
  };

  // 1. DevToolsActivePort, or Chrome exits / times out first
  const portFile = path.join(profileDir, "DevToolsActivePort");
  const t0 = Date.now();
  let port = "";
  while (!port) {
    if (exit !== null) {
      throw await fail(`chrome exited before DevToolsActivePort appeared`);
    }
    if (Date.now() - t0 > startTimeoutMs) throw await fail(`waiting for DevToolsActivePort timed out after ${startTimeoutMs}ms`);
    try {
      port = fs.readFileSync(portFile, "utf8").split("\n")[0].trim();
    } catch {}
    if (!port) await Promise.race([sleep(100), exited]);
  }

  // 2. a page target
  const t1 = Date.now();
  let target = null;
  while (!target) {
    if (exit !== null) throw await fail("chrome exited during target discovery");
    if (Date.now() - t1 > discoveryTimeoutMs) throw await fail(`page target discovery timed out after ${discoveryTimeoutMs}ms`);
    try {
      const list = await fetchJson(`http://127.0.0.1:${port}/json/list`, Math.max(100, discoveryTimeoutMs - (Date.now() - t1)));
      target = Array.isArray(list) ? list.find((t) => t.type === "page" && t.webSocketDebuggerUrl) : null;
    } catch {}
    if (!target) await sleep(100);
  }

  // 3. connect
  let cdp;
  try {
    cdp = await Cdp.connect(target.webSocketDebuggerUrl, { connectTimeoutMs, requestTimeoutMs });
  } catch (err) {
    throw await fail(err instanceof Error ? err.message : String(err));
  }
  // If Chrome dies mid-run, pending (and later) requests fail with its exit code, signal and stderr tail
  // instead of a bare "socket closed" or waiting for their timeouts.
  let closedByUs = false;
  const crashReason = async () => {
    if (!stdioClosed) await Promise.race([stdioDone, sleep(300)]); // let the stderr pipe drain
    const d = diagnostics();
    return `chrome exited while CDP was connected (${describeExit(d.exit)})${d.stderr ? `\n--- chrome stderr (tail) ---\n${d.stderr}` : ""}`;
  };
  cdp.explainClose = async () => {
    if (closedByUs) return null;
    await Promise.race([exited, sleep(1500)]);
    return exit !== null && !closedByUs ? crashReason() : null;
  };
  void exited.then(async () => {
    if (closedByUs) return;
    const reason = await crashReason();
    if (!closedByUs) cdp.abort(reason);
  });
  return {
    cdp,
    proc,
    diagnostics,
    close: async () => {
      closedByUs = true;
      cdp.close();
      kill();
      // resolved only once Chrome (and every helper holding its stdio) is gone, bounded
      await Promise.race([Promise.all([exited, stdioDone]), sleep(3000)]);
    },
  };
}

/**
 * Runs every cleanup (awaiting async ones such as `chrome.close()`, in reverse registration order) and then
 * removes `dir`, retrying transient ENOTEMPTY / EBUSY / EPERM. Never throws: failures are returned as warnings so
 * a cleanup problem can neither replace the original CDP diagnostic nor change the script's exit code.
 */
export async function runCleanupsAndRemove(cleanups, dir, { retries = 10, retryDelayMs = 100 } = {}) {
  const warnings = [];
  for (const c of [...cleanups].reverse()) {
    try {
      await c();
    } catch (err) {
      warnings.push(`cleanup failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  if (dir) {
    for (let attempt = 0; ; attempt++) {
      try {
        fs.rmSync(dir, { recursive: true, force: true });
        break;
      } catch (err) {
        const code = err && typeof err === "object" ? err.code : undefined;
        if (attempt < retries && ["ENOTEMPTY", "EBUSY", "EPERM"].includes(code)) {
          await sleep(retryDelayMs);
          continue;
        }
        warnings.push(`temp dir not removed (${dir}): ${err instanceof Error ? err.message : String(err)}`);
        break;
      }
    }
  }
  return { warnings };
}
