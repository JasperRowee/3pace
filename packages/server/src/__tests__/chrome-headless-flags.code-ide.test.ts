import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CHROME_PDF_TIMEOUT_MS, renderHtmlToPdfBuffer } from "../runtime/pdf-export.ts";

/**
 * Track 3 closeout #6 + red line: every headless Chrome 3pace launches must carry --use-mock-keychain and
 * --password-store=basic (never a macOS keychain prompt), and the PDF export timeout must survive a loaded full
 * suite (30 s).
 */
const REPO = path.resolve(__dirname, "../../../..");

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (["node_modules", "dist", "dist-ios", "release", ".git", "third_party"].includes(e.name)) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) sourceFiles(p, out);
    else if (/\.(ts|tsx|mjs|js|cjs)$/.test(e.name) && !/\.test\./.test(e.name)) out.push(p);
  }
  return out;
}

describe("headless Chrome launch flags", () => {
  it("every source file that launches headless Chrome also passes --use-mock-keychain and --password-store=basic", () => {
    const launchers = [...sourceFiles(path.join(REPO, "packages")), ...sourceFiles(path.join(REPO, "scripts"))].filter((f) =>
      /["'`]--headless(=new)?["'`]/.test(fs.readFileSync(f, "utf8")),
    );
    expect(launchers.length).toBeGreaterThan(0);
    const missing = launchers
      .filter((f) => {
        const src = fs.readFileSync(f, "utf8");
        return !src.includes("--use-mock-keychain") || !src.includes("--password-store=basic");
      })
      .map((f) => path.relative(REPO, f));
    expect(missing).toEqual([]);
  });
});

describe("renderHtmlToPdfBuffer", () => {
  let dir = "";
  const prev = process.env.THREE_PACE_CHROME_PATH;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "tp-pdf-flags-"));
  });
  afterEach(() => {
    if (prev === undefined) delete process.env.THREE_PACE_CHROME_PATH;
    else process.env.THREE_PACE_CHROME_PATH = prev;
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  it("passes the keychain flags to Chrome and allows 30 s", async () => {
    const argLog = path.join(dir, "args.log");
    const fake = path.join(dir, "fake-chrome.sh");
    fs.writeFileSync(
      fake,
      `#!/bin/sh\necho "$@" >> "${argLog}"\nfor a in "$@"; do case "$a" in --print-to-pdf=*) printf '%%PDF-1.4 fake' > "\${a#--print-to-pdf=}";; esac; done\n`,
      { mode: 0o755 },
    );
    process.env.THREE_PACE_CHROME_PATH = fake;
    const r = await renderHtmlToPdfBuffer("<p>x</p>");
    expect(r.engine).toBe("chrome_pdf");
    const args = fs.readFileSync(argLog, "utf8");
    expect(args).toContain("--use-mock-keychain");
    expect(args).toContain("--password-store=basic");
    expect(CHROME_PDF_TIMEOUT_MS).toBe(30_000);
  });
});
