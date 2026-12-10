import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type RunningThreePaceServer, startThreePaceServer } from "../index.ts";
import { renderHtmlToPdfBuffer } from "../runtime/pdf-export.ts";

/**
 * Track 3 round 2 #6: a headless-Chrome failure must never be swallowed. The exit reason (code / signal / timeout /
 * stderr tail) is kept and surfaced; a PDF Chrome fully wrote before a noisy exit is still used; a transient failure
 * is retried once; and a direct download that falls back to HTML says why in its headers.
 */
let dir = "";
const prevChrome = process.env.THREE_PACE_CHROME_PATH;
const servers: RunningThreePaceServer[] = [];
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "tp-pdf-diag-"));
  process.env.THREE_PACE_TEST_MODE = "1";
  process.env.THREE_PACE_DISABLE_AUTO_RESUME = "1";
});
afterEach(async () => {
  for (const s of servers.splice(0)) await s.close();
  if (prevChrome === undefined) delete process.env.THREE_PACE_CHROME_PATH;
  else process.env.THREE_PACE_CHROME_PATH = prevChrome;
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

/** Fake Chrome: `body` runs with $OUT = the --print-to-pdf path and $COUNT = a per-test invocation counter file. */
function fakeChrome(body: string): string {
  const p = path.join(dir, "fake-chrome.sh");
  const count = path.join(dir, "count");
  fs.writeFileSync(
    p,
    `#!/bin/sh\nCOUNT="${count}"\necho x >> "$COUNT"\nOUT=""\nfor a in "$@"; do case "$a" in --print-to-pdf=*) OUT="\${a#--print-to-pdf=}";; esac; done\n${body}\n`,
    { mode: 0o755 },
  );
  process.env.THREE_PACE_CHROME_PATH = p;
  return count;
}
const PDF = `printf '%%PDF-1.4 fake pdf body\\n%%%%EOF\\n' > "$OUT"`;
const calls = (count: string) => fs.readFileSync(count, "utf8").trim().split("\n").length;

describe("renderHtmlToPdfBuffer · diagnosable Chrome exits", () => {
  it("keeps the exit code + stderr tail when Chrome fails (no silent html_only)", async () => {
    fakeChrome(`echo "FATAL: GPU process crashed" >&2\nexit 3`);
    const r = await renderHtmlToPdfBuffer("<p>x</p>");
    expect(r.engine).toBe("html_only");
    expect(r.diagnostic).toMatchObject({ exitCode: 3, timedOut: false });
    expect(r.diagnostic?.stderrTail).toContain("GPU process crashed");
    expect(r.diagnostic?.attempts).toBe(2);
  });

  it("a PDF fully written before a non-zero exit is still returned", async () => {
    fakeChrome(`${PDF}\necho "crash during shutdown" >&2\nexit 1`);
    const r = await renderHtmlToPdfBuffer("<p>x</p>");
    expect(r.engine).toBe("chrome_pdf");
    expect(r.buffer?.subarray(0, 5).toString("ascii")).toBe("%PDF-");
  });

  it("a transient failure is retried once", async () => {
    const count = fakeChrome(`if [ "$(wc -l < "$COUNT")" -lt 2 ]; then echo "profile lock busy" >&2; exit 21; fi\n${PDF}`);
    const r = await renderHtmlToPdfBuffer("<p>x</p>");
    expect(r.engine).toBe("chrome_pdf");
    expect(calls(count)).toBe(2);
  });

  it("HTTP ?download=1: an HTML fallback carries the engine + Chrome exit reason headers", async () => {
    fakeChrome(`echo "renderer died" >&2\nexit 9`);
    const srv = await startThreePaceServer({ port: 0, host: "127.0.0.1", dataDir: path.join(dir, "data") });
    servers.push(srv);
    const created = await fetch(`${srv.baseUrl}/api/docs`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title: "Diag", kind: "doc", content: "# hi" }),
    });
    const docId = ((await created.json()) as { doc: { id: string } }).doc.id;
    const res = await fetch(`${srv.baseUrl}/api/docs/${docId}/export-pdf?download=1`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    expect(res.headers.get("content-type")).toContain("text/html");
    expect(res.headers.get("x-3pace-pdf-engine")).toBe("html_only");
    expect(res.headers.get("x-3pace-pdf-fallback-reason")).toMatch(/exit 9/);
    expect(res.headers.get("x-3pace-pdf-fallback-reason")).toMatch(/renderer died/);
  });
});
