import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Astra round 3 · Track 3 #3 — the viewport script removes Chrome's temp dir only AFTER the Chrome process group
 * has exited, and retries a bounded number of times on ENOTEMPTY / EBUSY (handles still closing), so cleanup never
 * turns a passing run into a non-zero exit.
 */
// @ts-expect-error — plain .mjs helper without type declarations
const load = () => import("../viewport-cleanup.mjs") as Promise<{
  stopProcessAndRemoveDir: (proc: import("node:child_process").ChildProcess, dir: string, opts?: { exitTimeoutMs?: number; retries?: number }) => Promise<void>;
  removeDirWithRetry: (dir: string, opts?: { retries?: number; delayMs?: number; rm?: (d: string) => void }) => Promise<void>;
}>;
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

describe("viewport cleanup", () => {
  it("a process group still writing into the dir (Chrome-like): killed, awaited, dir removed, no throw", async () => {
    const { stopProcessAndRemoveDir } = await load();
    for (let round = 0; round < 5; round++) {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tp-vp-clean-"));
      const writer = spawn("/bin/sh", ["-c", `i=0; while true; do mkdir -p "${dir}/p/$i" && echo x > "${dir}/p/$i/f"; i=$((i+1)); done & wait`], { detached: true, stdio: "ignore" });
      await new Promise((r) => setTimeout(r, 120));
      await stopProcessAndRemoveDir(writer, dir, { exitTimeoutMs: 3000 });
      expect(fs.existsSync(dir)).toBe(false);
      expect(alive(writer.pid!)).toBe(false);
    }
  });

  it("ENOTEMPTY on the first attempts is retried (bounded); a persistent failure surfaces after the limit", async () => {
    const { removeDirWithRetry } = await load();
    let calls = 0;
    await removeDirWithRetry("/nonexistent-ok", {
      retries: 5,
      delayMs: 1,
      rm: () => {
        calls += 1;
        if (calls < 3) throw Object.assign(new Error("ENOTEMPTY: directory not empty"), { code: "ENOTEMPTY" });
      },
    });
    expect(calls).toBe(3);
    let n = 0;
    await expect(
      removeDirWithRetry("/x", { retries: 3, delayMs: 1, rm: () => { n += 1; throw Object.assign(new Error("ENOTEMPTY"), { code: "ENOTEMPTY" }); } }),
    ).rejects.toThrow(/ENOTEMPTY/);
    expect(n).toBe(3);
  });

  it("editor-shell-viewport.mjs uses the awaited cleanup (no bare rmSync of the Chrome temp root, Chrome in its own group)", () => {
    const src = fs.readFileSync(path.join(__dirname, "..", "editor-shell-viewport.mjs"), "utf8");
    expect(src).toContain("viewport-cleanup.mjs");
    expect(src).not.toMatch(/fs\.rmSync\(tmpRoot/);
    // Wave 2 merge: Chrome is launched through the shared CDP harness (Track 7), which starts it in its own process
    // group with the keychain-safe flags; the profile is removed with the group-aware helper after Chrome is gone
    expect(src).toMatch(/launchHeadlessChrome\(/);
    expect(src).toMatch(/stopProcessAndRemoveDir\(chrome\.proc,/);
    const harness = fs.readFileSync(path.join(__dirname, "..", "cdp-harness.mjs"), "utf8");
    expect(harness).toMatch(/detached:\s*true/);
    expect(harness).toContain("--use-mock-keychain");
    expect(harness).toContain("--password-store=basic");
  });
});
