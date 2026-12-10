/**
 * Viewport-script cleanup (Track 3): Chrome's temp dir is removed only after the Chrome process GROUP has exited
 * (helpers keep writing profile files for a moment after the parent dies), with a bounded retry for
 * ENOTEMPTY / EBUSY / EPERM from handles that are still closing.
 */
import fs from "node:fs";

const RETRYABLE = new Set(["ENOTEMPTY", "EBUSY", "EPERM", "EACCES"]);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function killGroup(proc) {
  if (!proc || proc.exitCode !== null || proc.signalCode !== null) return;
  try {
    if (proc.pid) process.kill(-proc.pid, "SIGKILL");
  } catch {
    try {
      proc.kill("SIGKILL");
    } catch {
      /* already gone */
    }
  }
}

/** Resolves when `proc` has exited (or after `timeoutMs`, whichever is first). */
export function waitForExit(proc, timeoutMs = 5000) {
  if (!proc || proc.exitCode !== null || proc.signalCode !== null) return Promise.resolve(true);
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(false), timeoutMs);
    proc.once("exit", () => {
      clearTimeout(timer);
      resolve(true);
    });
  });
}

export async function removeDirWithRetry(dir, opts = {}) {
  const retries = opts.retries ?? 8;
  const delayMs = opts.delayMs ?? 150;
  const rm = opts.rm ?? ((d) => fs.rmSync(d, { recursive: true, force: true }));
  for (let attempt = 1; ; attempt++) {
    try {
      rm(dir);
      return;
    } catch (err) {
      if (!RETRYABLE.has(err?.code) || attempt >= retries) throw err;
      await sleep(delayMs * attempt);
    }
  }
}

export async function stopProcessAndRemoveDir(proc, dir, opts = {}) {
  killGroup(proc);
  await waitForExit(proc, opts.exitTimeoutMs ?? 5000);
  // the group leader is gone; give orphaned helpers of the group a final kill and a beat to release handles
  killGroup(proc);
  if (proc?.pid) {
    try {
      process.kill(-proc.pid, "SIGKILL");
    } catch {
      /* group empty */
    }
  }
  await sleep(50);
  await removeDirWithRetry(dir, { retries: opts.retries });
}
