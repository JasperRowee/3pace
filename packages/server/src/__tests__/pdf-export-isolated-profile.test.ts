import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { renderHtmlToPdfBuffer } from "../runtime/pdf-export.ts";

/**
 * Headless PDF export must never share the user's default Chrome profile: a shared profile lock makes
 * concurrent exports (or a running Chrome) hang until the timeout and silently fall back to html_only.
 */
let dir = "";
let argLog = "";
const prevPath = process.env.THREE_PACE_CHROME_PATH;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "tp-pdf-profile-"));
  argLog = path.join(dir, "args.log");
  const fake = path.join(dir, "fake-chrome.sh");
  fs.writeFileSync(
    fake,
    `#!/bin/sh
echo "$@" >> "${argLog}"
for a in "$@"; do case "$a" in --print-to-pdf=*) printf '%%PDF-1.4 fake' > "\${a#--print-to-pdf=}";; esac; done
`,
    { mode: 0o755 },
  );
  process.env.THREE_PACE_CHROME_PATH = fake;
});
afterEach(() => {
  if (prevPath === undefined) delete process.env.THREE_PACE_CHROME_PATH;
  else process.env.THREE_PACE_CHROME_PATH = prevPath;
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

describe("renderHtmlToPdfBuffer", () => {
  it("runs every export in its own throwaway Chrome profile", async () => {
    const [a, b] = await Promise.all([renderHtmlToPdfBuffer("<p>a</p>"), renderHtmlToPdfBuffer("<p>b</p>")]);
    expect(a.engine).toBe("chrome_pdf");
    expect(b.engine).toBe("chrome_pdf");
    const calls = fs.readFileSync(argLog, "utf8").trim().split("\n");
    expect(calls).toHaveLength(2);
    const profiles = calls.map((c) => /--user-data-dir=(\S+)/.exec(c)?.[1]);
    expect(profiles.every((p) => p && p.startsWith(fs.realpathSync(os.tmpdir())) || p?.startsWith(os.tmpdir()))).toBe(true);
    expect(new Set(profiles).size).toBe(2);
    for (const p of profiles) expect(fs.existsSync(p!)).toBe(false); // cleaned up
    expect(calls.every((c) => c.includes("--no-first-run"))).toBe(true);
  });
});
