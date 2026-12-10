/**
 * Bounded headless-Chrome print (Track 7). `--print-to-pdf` Chrome often keeps running after the PDF is written
 * (exit watchdog, keychain / GPU helpers), so waiting for the process to exit made exports hang until the timeout
 * and kept the HTTP request — and therefore server shutdown — open. This runner:
 *  - spawns Chrome in its own process group and captures the stderr tail for diagnostics;
 *  - polls the `--print-to-pdf=` target and, once a COMPLETE PDF is there (`%PDF-` head, `%%EOF` trailer, size
 *    stable across two polls), kills the whole group and resolves;
 *  - enforces one overall deadline (SIGKILL to the group) and rejects with stage + stderr;
 *  - tracks every live render so `killAllChromeRenders()` (server close) ends them immediately.
 * Every outcome is reported through `onStage` so callers keep per-stage diagnostics.
 */
import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";

export type ChromeStage =
  | { stage: "spawned"; pid: number | undefined }
  | { stage: "pdf_ready"; bytes: number; ms: number }
  | { stage: "exited"; code: number | null; signal: NodeJS.Signals | null; ms: number }
  | { stage: "timeout"; ms: number; stderr: string }
  | { stage: "spawn_error"; message: string };

export class ChromeRunError extends Error {
  constructor(
    message: string,
    readonly code: string | number | null,
    readonly signal: NodeJS.Signals | null,
    readonly stderr: string,
  ) {
    super(message);
  }
}

const live = new Set<ChildProcess>();
/** Renders ended by `killAllChromeRenders()` (server close): reported as ABORTED so callers never retry them. */
const aborted = new WeakSet<ChildProcess>();
const STDERR_TAIL = 4096;

function killGroup(child: ChildProcess): void {
  if (child.exitCode !== null || child.signalCode !== null) return;
  try {
    if (child.pid) process.kill(-child.pid, "SIGKILL");
  } catch {
    try {
      child.kill("SIGKILL");
    } catch {
      // already gone
    }
  }
}

/** Kills every in-flight Chrome render (server shutdown). */
export function killAllChromeRenders(): void {
  for (const child of live) {
    aborted.add(child);
    killGroup(child);
  }
  live.clear();
}

/** A complete PDF: magic header and an `%%EOF` trailer near the end. */
export function isCompletePdf(file: string): number {
  let fd: number | null = null;
  try {
    const st = fs.lstatSync(file);
    if (!st.isFile() || st.size < 16) return 0;
    fd = fs.openSync(file, "r");
    const head = Buffer.alloc(5);
    fs.readSync(fd, head, 0, 5, 0);
    if (head.toString("ascii") !== "%PDF-") return 0;
    const tailLen = Math.min(1024, st.size);
    const tail = Buffer.alloc(tailLen);
    fs.readSync(fd, tail, 0, tailLen, st.size - tailLen);
    return tail.toString("latin1").includes("%%EOF") ? st.size : 0;
  } catch {
    return 0;
  } finally {
    if (fd !== null) fs.closeSync(fd);
  }
}

export function runChromePrintBounded(
  bin: string,
  args: string[],
  opts: { timeoutMs: number; pollMs?: number; onStage?: (s: ChromeStage) => void },
): Promise<{ pdfReady: boolean; stderr: string }> {
  const pdfArg = args.find((a) => a.startsWith("--print-to-pdf="));
  const pdfPath = pdfArg ? pdfArg.slice("--print-to-pdf=".length) : null;
  const pollMs = opts.pollMs ?? 150;
  const started = Date.now();
  return new Promise((resolve, reject) => {
    let stderr = "";
    let settled = false;
    let lastSize = -1;
    let child: ChildProcess;
    try {
      child = spawn(bin, args, { detached: true, stdio: ["ignore", "ignore", "pipe"] });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      opts.onStage?.({ stage: "spawn_error", message });
      reject(new ChromeRunError(message, "SPAWN_FAILED", null, ""));
      return;
    }
    live.add(child);
    opts.onStage?.({ stage: "spawned", pid: child.pid });
    child.stderr?.on("data", (chunk: Buffer) => {
      stderr = (stderr + chunk.toString("utf8")).slice(-STDERR_TAIL);
    });
    let closed = false;
    const onClosed: Array<() => void> = [];
    child.on("close", () => {
      closed = true;
      for (const f of onClosed.splice(0)) f();
    });
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearInterval(poll);
      clearTimeout(deadline);
      killGroup(child);
      live.delete(child);
      // settle once stderr is drained (bounded grace), so the diagnostic carries Chrome's last words
      if (closed) return fn();
      const grace = setTimeout(() => fn(), 300);
      grace.unref?.();
      onClosed.push(() => {
        clearTimeout(grace);
        fn();
      });
    };
    const poll = setInterval(() => {
      if (!pdfPath) return;
      const size = isCompletePdf(pdfPath);
      if (size > 0 && size === lastSize) {
        opts.onStage?.({ stage: "pdf_ready", bytes: size, ms: Date.now() - started });
        finish(() => resolve({ pdfReady: true, stderr }));
        return;
      }
      lastSize = size;
    }, pollMs);
    const deadline = setTimeout(() => {
      const ms = Date.now() - started;
      opts.onStage?.({ stage: "timeout", ms, stderr });
      finish(() => reject(new ChromeRunError(`chrome print timed out after ${ms}ms`, "TIMEOUT", "SIGKILL", stderr)));
    }, opts.timeoutMs);
    child.on("error", (err) => {
      opts.onStage?.({ stage: "spawn_error", message: err.message });
      finish(() => reject(new ChromeRunError(err.message, "SPAWN_FAILED", null, stderr)));
    });
    child.on("exit", (code, signal) => {
      opts.onStage?.({ stage: "exited", code, signal, ms: Date.now() - started });
      const ready = pdfPath ? isCompletePdf(pdfPath) > 0 : false;
      if (code === 0 || ready) finish(() => resolve({ pdfReady: ready, stderr }));
      else if (aborted.has(child)) finish(() => reject(new ChromeRunError("chrome render aborted (server closing)", "ABORTED", signal, stderr)));
      else finish(() => reject(new ChromeRunError(`chrome exited with code ${code ?? signal}`, code, signal, stderr)));
    });
  });
}
