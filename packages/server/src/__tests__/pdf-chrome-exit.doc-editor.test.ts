import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { renderHtmlToPdfBuffer } from "../runtime/pdf-export.ts";

/**
 * Root cause of `v030-wave2` html_only under an isolated HOME / TMPDIR: headless Chrome writes the PDF in ~1 s but its
 * teardown watchdog then stalls ~10 s and exits 2. Success must be judged by the output file (a complete %PDF-…%%EOF),
 * not by the exit status, and Chrome must not be waited on once the file is complete. Failures carry diagnostics.
 */
const PDF = "%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n";
let dir = "";
const prevPath = process.env.THREE_PACE_CHROME_PATH;
const prevDisable = process.env.THREE_PACE_DISABLE_CHROME_PDF;

function fakeChrome(body: string): string {
  const p = path.join(dir, `chrome-${Math.random().toString(36).slice(2)}.mjs`);
  fs.writeFileSync(
    p,
    `#!/usr/bin/env node\nimport fs from "node:fs";\nconst out = process.argv.find((a) => a.startsWith("--print-to-pdf="))?.slice(15);\n${body}\n`,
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

describe("renderHtmlToPdfBuffer · Chrome exit handling", () => {
  it("a complete PDF counts even when Chrome then hangs and exits non-zero, and Chrome is not waited on", async () => {
    fakeChrome(`fs.writeFileSync(out, ${JSON.stringify(PDF)});\nprocess.stderr.write("Teardown watchdog expired\\n");\nsetTimeout(() => process.exit(2), 20_000);`);
    const t0 = Date.now();
    const r = await renderHtmlToPdfBuffer("<p>x</p>");
    expect(r.engine).toBe("chrome_pdf");
    expect(r.buffer?.subarray(0, 5).toString()).toBe("%PDF-");
    // Chrome would only exit after 20s: finishing well before that proves it is not waited on (start-up latency included)
    expect(Date.now() - t0).toBeLessThan(12_000);
  }, 45_000);

  it("failure keeps diagnostics: exit code, stderr tail and output state", async () => {
    fakeChrome(`process.stderr.write("boom: cannot open profile\\n");\nprocess.exit(3);`);
    const r = await renderHtmlToPdfBuffer("<p>x</p>");
    expect(r.engine).toBe("html_only");
    expect(r.diagnostic).toMatchObject({ reason: "chrome_failed", exitCode: 3, timedOut: false, outputBytes: 0 });
    expect(r.diagnostic?.stderrTail).toContain("boom: cannot open profile");
  });

  it("output that is not a PDF is rejected with diagnostics", async () => {
    fakeChrome(`fs.writeFileSync(out, "<html>not a pdf</html>");\nprocess.exit(0);`);
    const r = await renderHtmlToPdfBuffer("<p>x</p>");
    expect(r.engine).toBe("html_only");
    expect(r.diagnostic).toMatchObject({ reason: "invalid_output", exitCode: 0 });
    expect(r.diagnostic?.outputBytes).toBeGreaterThan(0);
  });

  it("a half-written PDF (no %%EOF yet) is not taken while Chrome is still writing", async () => {
    fakeChrome(`fs.writeFileSync(out, "%PDF-1.4\\npartial");\nsetTimeout(() => { fs.appendFileSync(out, "\\n%%EOF\\n"); }, 900);\nsetTimeout(() => process.exit(0), 3000);`);
    const r = await renderHtmlToPdfBuffer("<p>x</p>");
    expect(r.engine).toBe("chrome_pdf");
    expect(r.buffer?.toString("latin1")).toContain("%%EOF");
  }, 20_000);

  it("no Chrome → html_only with reason", async () => {
    process.env.THREE_PACE_DISABLE_CHROME_PDF = "1";
    const r = await renderHtmlToPdfBuffer("<p>x</p>");
    expect(r).toMatchObject({ engine: "html_only", diagnostic: { reason: "no_chrome" } });
  });
});

describe("export-pdf · template isolation on the server path", () => {
  const LOG = () => path.join(dir, "chrome-args.json");
  function recordingChrome() {
    fakeChrome(
      `fs.writeFileSync(${JSON.stringify(path.join("__DIR__", "chrome-args.json"))}.replace("__DIR__", process.env.TP_FAKE_DIR), JSON.stringify(process.argv.slice(2)));\n` +
        `const page = process.argv.at(-1).replace("file://", "");\n` +
        `fs.copyFileSync(decodeURIComponent(page), process.env.TP_FAKE_DIR + "/input-copy.html");\n` +
        `fs.writeFileSync(out, ${JSON.stringify(PDF)});\nprocess.exit(0);`,
    );
    process.env.TP_FAKE_DIR = dir;
  }

  it("pdf_template docs (stored or client HTML) render under a no-script, no-egress CSP", async () => {
    recordingChrome();
    const { exportDocToPdf } = await import("../runtime/pdf-export.ts");
    const doc = { id: "d1", title: "模板", kind: "pdf_template", content: "<!DOCTYPE html><html><head></head><body><script>fetch('https://evil')</script><p>x</p></body></html>" } as never;
    const r = await exportDocToPdf(dir, doc, {});
    expect(r.engine).toBe("chrome_pdf");
    const args = JSON.parse(fs.readFileSync(LOG(), "utf8")) as string[];
    expect(args).toEqual(expect.arrayContaining(["--use-mock-keychain", "--password-store=basic"]));
    const html = fs.readFileSync(path.join(dir, "input-copy.html"), "utf8");
    expect(html).toMatch(/<meta http-equiv="Content-Security-Policy" content="[^"]*script-src 'none'[^"]*connect-src 'none'/);

    const clientHtml = await exportDocToPdf(dir, { ...(doc as object), kind: "doc" } as never, { html: "<p>client</p>", isolated: true });
    expect(clientHtml.engine).toBe("chrome_pdf");
    expect(fs.readFileSync(path.join(dir, "input-copy.html"), "utf8")).toContain("script-src 'none'");
  });

  it("Astra round 3: ordinary docs are isolated too, without a script switch; keychain flags stay", async () => {
    recordingChrome();
    const { exportDocToPdf } = await import("../runtime/pdf-export.ts");
    await exportDocToPdf(dir, { id: "d2", title: "文档", kind: "doc", content: "# 标题" } as never, {});
    const args = JSON.parse(fs.readFileSync(LOG(), "utf8")) as string[];
    expect(fs.readFileSync(path.join(dir, "input-copy.html"), "utf8")).toContain("Content-Security-Policy");
    expect(args.some((a) => a.startsWith("--blink-settings"))).toBe(false);
    expect(args).toEqual(expect.arrayContaining(["--use-mock-keychain", "--password-store=basic"]));
  });
});
