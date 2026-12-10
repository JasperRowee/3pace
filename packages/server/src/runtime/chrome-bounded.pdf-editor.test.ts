import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startThreePaceServer } from "../index.ts";
import { runChromePrintBounded } from "./chrome-bounded-exec.ts";
import { renderHtmlToPdfBuffer } from "./pdf-export.ts";
import { renderHtmlToPdfFile } from "./pdf-template-render.ts";

/**
 * Astra round 4 · Track 7 #4 — headless Chrome that keeps running after writing the PDF (exit watchdog) must not
 * hold an export (or server shutdown) until a timeout: a complete PDF ends the render, every run has a bounded
 * deadline with the stderr tail in its diagnostics, and closing the server kills in-flight renders.
 */
let tmp: string;
const prevChrome = process.env.THREE_PACE_CHROME_PATH;
const prevDisable = process.env.THREE_PACE_DISABLE_CHROME_PDF;
beforeEach(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "tp-chrome-bounded-")));
  delete process.env.THREE_PACE_DISABLE_CHROME_PDF;
});
afterEach(() => {
  if (prevChrome === undefined) delete process.env.THREE_PACE_CHROME_PATH;
  else process.env.THREE_PACE_CHROME_PATH = prevChrome;
  if (prevDisable !== undefined) process.env.THREE_PACE_DISABLE_CHROME_PDF = prevDisable;
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

const pidFile = () => path.join(tmp, "chrome.pid");
/** fake Chrome: optionally writes a complete PDF, then lingers like the real exit watchdog case */
function fakeChrome(writePdf: boolean): string {
  const f = path.join(tmp, writePdf ? "linger-pdf.sh" : "linger-nopdf.sh");
  fs.writeFileSync(
    f,
    `#!/bin/sh\necho "fake chrome stderr marker" >&2\necho $$ > "${pidFile()}"\nfor a in "$@"; do case "$a" in --print-to-pdf=*) out="\${a#--print-to-pdf=}";; esac; done\n` +
      (writePdf ? `printf '%%PDF-1.7\\n1 0 obj<<>>endobj\\ntrailer<<>>\\n%%%%EOF\\n' > "$out"\n` : "") +
      `sleep 60\n`,
    { mode: 0o755 },
  );
  return f;
}
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const pidOf = () => Number(fs.readFileSync(pidFile(), "utf8").trim());
/** SIGKILL delivery / reaping is not instant on a loaded machine: wait (bounded) for the process to be gone. */
async function goneWithin(pid: number, ms = 5000): Promise<boolean> {
  const end = Date.now() + ms;
  while (alive(pid)) {
    if (Date.now() > end) return false;
    await new Promise((r) => setTimeout(r, 20));
  }
  return true;
}
/**
 * Readiness signal: the fake Chrome writes its pid file first thing. Elapsed time is measured from that moment, so a
 * busy machine's process start-up latency never counts against the "prompt" bound (only our post-start behaviour).
 */
async function msSinceChromeReady<T>(work: Promise<T>): Promise<{ value: T; ms: number }> {
  let readyAt = 0;
  let done = false;
  const watcher = (async () => {
    while (!done && !readyAt) {
      if (fs.existsSync(pidFile())) readyAt = Date.now();
      else await new Promise((r) => setTimeout(r, 5));
    }
  })();
  const value = await work.finally(() => {
    done = true;
  });
  await watcher;
  expect(readyAt, "fake Chrome started (pid file written)").toBeGreaterThan(0);
  return { value, ms: Date.now() - readyAt };
}

describe("bounded Chrome print", () => {
  it("template render: a complete PDF ends the run promptly and the lingering Chrome is killed", async () => {
    const out = path.join(tmp, "out", "x.pdf");
    fs.mkdirSync(path.dirname(out));
    const { value: ok, ms } = await msSinceChromeReady(
      renderHtmlToPdfFile("<p>x</p>", out, { chromePath: fakeChrome(true), timeoutMs: 20_000, trustedRoot: tmp, onDiagnostic: () => {} }),
    );
    expect(ok).toBe(true);
    expect(ms).toBeLessThan(4000); // far below the 20s deadline: the complete PDF ended the run
    expect(fs.readFileSync(out, "latin1")).toContain("%%EOF");
    expect(await goneWithin(pidOf())).toBe(true);
  });

  it("doc export: a lingering Chrome after a complete PDF yields chrome_pdf (not an html fallback) promptly", async () => {
    process.env.THREE_PACE_CHROME_PATH = fakeChrome(true);
    const { value: r, ms } = await msSinceChromeReady(renderHtmlToPdfBuffer("<p>x</p>"));
    expect(r.engine).toBe("chrome_pdf");
    expect(ms).toBeLessThan(4000); // far below CHROME_PDF_TIMEOUT_MS: the complete PDF ended the run
    expect(await goneWithin(pidOf())).toBe(true);
  });

  it("no PDF ever: bounded by the deadline; the error carries stage and the stderr tail; Chrome is killed", async () => {
    const stages: string[] = [];
    const t0 = Date.now();
    const err = await runChromePrintBounded(fakeChrome(false), [`--print-to-pdf=${path.join(tmp, "never.pdf")}`], {
      timeoutMs: 4000,
      onStage: (s) => stages.push(s.stage),
    }).catch((e: unknown) => e as { code?: unknown; stderr?: string });
    // the deadline (armed at spawn) ends the run: not before it, and not long after it
    expect(Date.now() - t0).toBeGreaterThanOrEqual(3900);
    expect(Date.now() - t0).toBeLessThan(4000 + 5000);
    expect((err as { code?: unknown }).code).toBe("TIMEOUT");
    expect((err as { stderr?: string }).stderr).toContain("fake chrome stderr marker");
    expect(stages).toEqual(expect.arrayContaining(["spawned", "timeout"]));
    expect(await goneWithin(pidOf())).toBe(true);
  });

  it("server close during an in-flight export finishes promptly and kills the render", async () => {
    process.env.THREE_PACE_CHROME_PATH = fakeChrome(false);
    const dataDir = path.join(tmp, "data");
    fs.mkdirSync(dataDir);
    const srv = await startThreePaceServer({ port: 0, host: "127.0.0.1", dataDir });
    const docId = srv.store.mutate("seed", (snap) => {
      snap.docs.unshift({ id: "doc_slow", kind: "doc", title: "慢", content: "x", ownerId: snap.me.id, grants: [], visibility: "private", createdAt: 1, updatedAt: 1 } as never);
      return "doc_slow";
    });
    const pending = fetch(`${srv.baseUrl}/api/docs/${docId}/export-pdf`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" }).catch(() => null);
    // readiness signal: the render's Chrome is up (bounded wait — start-up latency is not what this test measures)
    for (let end = Date.now() + 20_000; Date.now() < end && !fs.existsSync(pidFile()); ) await new Promise((r) => setTimeout(r, 20));
    expect(fs.existsSync(pidFile())).toBe(true);
    const t0 = Date.now();
    await srv.close();
    // close kills the render: it never waits out the render deadline (CHROME_PDF_TIMEOUT_MS = 30s)
    expect(Date.now() - t0).toBeLessThan(10_000);
    await pending;
    expect(await goneWithin(pidOf())).toBe(true);
  }, 45_000);
});
