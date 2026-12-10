/**
 * Test fixture: the default CLI account of an engine only exists when its CLI is detected on PATH. Tests that
 * assert those default accounts install stub executables (exit 0, no output) at the FRONT of `process.env.PATH`
 * before the first CLI lookup, so they pass in a clean environment (empty HOME, minimal PATH) without depending on
 * what the developer machine has installed. Real binaries found earlier on the login-shell PATH still win.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export function installCliProbeFixture(names: readonly string[] = ["claude", "codex"]): { dir: string; dispose: () => void } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tp-cli-probe-"));
  for (const name of names) fs.writeFileSync(path.join(dir, name), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  const prev = process.env.PATH;
  process.env.PATH = `${dir}${path.delimiter}${prev ?? ""}`;
  return {
    dir,
    dispose: () => {
      process.env.PATH = prev;
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}
