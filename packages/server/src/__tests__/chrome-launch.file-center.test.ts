import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CHROME_PDF_TIMEOUT_MS, renderHtmlToPdfBuffer } from "../runtime/pdf-export.ts";
import { chromeKeychainArgs, liveBrowserChromeArgs } from "../runtime/live-browser.ts";

/**
 * Astra closing #6 — headless Chrome never touches the macOS keychain and failures are diagnosable.
 * Root causes (isolated HOME / TMPDIR): headless Chrome writes the PDF in ~1 s, then its teardown watchdog stalls
 * ~10 s and exits 2 (success must be judged by the output file); without a login keychain Chrome blocks its first
 * http(s) navigation on "Chrome Safe Storage" (the mock keychain avoids the prompt entirely).
 */
const PDF = "%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n";
let dir = "";
const prevPath = process.env.THREE_PACE_CHROME_PATH;
const prevDisable = process.env.THREE_PACE_DISABLE_CHROME_PDF;

function fakeChrome(body: string): string {
  const p = path.join(dir, `chrome-${Math.random().toString(36).slice(2)}.mjs`);
  fs.writeFileSync(
    p,
    `#!/usr/bin/env node\nimport fs from "node:fs";\nfs.appendFileSync(${JSON.stringify(path.join(dir, "args.log"))}, process.argv.slice(2).join(" ") + "\\n");\nconst out = process.argv.find((a) => a.startsWith("--print-to-pdf="))?.slice(15);\n${body}\n`,
    { mode: 0o755 },
  );
  process.env.THREE_PACE_CHROME_PATH = p;
  return p;
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "fake-chrome-"));
  delete process.env.THREE_PACE_DISABLE_CHROME_PDF;
});
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  if (prevPath === undefined) delete process.env.THREE_PACE_CHROME_PATH;
  else process.env.THREE_PACE_CHROME_PATH = prevPath;
  if (prevDisable === undefined) delete process.env.THREE_PACE_DISABLE_CHROME_PDF;
  else process.env.THREE_PACE_DISABLE_CHROME_PDF = prevDisable;
});

describe("PDF export Chrome launch", () => {
  it("timeout is 30 s and every launch carries the keychain guards", async () => {
    expect(CHROME_PDF_TIMEOUT_MS).toBe(30_000);
    fakeChrome(`fs.writeFileSync(out, ${JSON.stringify(PDF)}); process.exit(0);`);
    await renderHtmlToPdfBuffer("<p>x</p>");
    const args = fs.readFileSync(path.join(dir, "args.log"), "utf8");
    expect(args).toContain("--use-mock-keychain");
    expect(args).toContain("--password-store=basic");
    expect(args).toContain("--headless=new");
  });

  it("a complete PDF counts even when Chrome then hangs and exits non-zero; Chrome is not waited on", async () => {
    fakeChrome(`fs.writeFileSync(out, ${JSON.stringify(PDF)});\nprocess.stderr.write("Teardown watchdog expired\\n");\nsetTimeout(() => process.exit(2), 20_000);`);
    const t0 = Date.now();
    const r = await renderHtmlToPdfBuffer("<p>x</p>");
    expect(r.engine).toBe("chrome_pdf");
    // Chrome would only exit after 20s: finishing well before that proves it is not waited on (start-up latency included)
    expect(Date.now() - t0).toBeLessThan(12_000);
  }, 45_000);

  it("failures carry diagnostics: exit code, stderr tail, output size", async () => {
    fakeChrome(`process.stderr.write("boom: cannot open profile\\n");\nprocess.exit(3);`);
    const r = await renderHtmlToPdfBuffer("<p>x</p>");
    expect(r.engine).toBe("html_only");
    expect(r.diagnostic).toMatchObject({ reason: "chrome_failed", exitCode: 3, timedOut: false, outputBytes: 0 });
    expect(r.diagnostic?.stderrTail).toContain("boom: cannot open profile");
  });

  it("a half-written PDF (no %%EOF yet) is not taken while Chrome is still writing", async () => {
    fakeChrome(`fs.writeFileSync(out, "%PDF-1.4\\\\npartial");\nsetTimeout(() => { fs.appendFileSync(out, "\\\\n%%EOF\\\\n"); }, 900);\nsetTimeout(() => process.exit(0), 3000);`);
    const r = await renderHtmlToPdfBuffer("<p>x</p>");
    expect(r.engine).toBe("chrome_pdf");
    expect(r.buffer?.toString("latin1")).toContain("%%EOF");
  }, 20_000);
});

describe("Live Browser Chrome launch", () => {
  it("headless launches always carry the keychain guards", () => {
    const args = liveBrowserChromeArgs({ profileDir: "/tmp/p", port: 9222, headless: true, url: "about:blank" });
    expect(args).toContain("--use-mock-keychain");
    expect(args).toContain("--password-store=basic");
    expect(args).toContain("--headless=new");
  });

  it("headed launches use the mock keychain only when there is no login keychain (real profiles keep cookies)", () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "kc-home-"));
    expect(chromeKeychainArgs({ home, platform: "darwin" })).toEqual(["--use-mock-keychain", "--password-store=basic"]);
    fs.mkdirSync(path.join(home, "Library", "Keychains"), { recursive: true });
    fs.writeFileSync(path.join(home, "Library", "Keychains", "login.keychain-db"), "");
    expect(chromeKeychainArgs({ home, platform: "darwin" })).toEqual([]);
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });
});
