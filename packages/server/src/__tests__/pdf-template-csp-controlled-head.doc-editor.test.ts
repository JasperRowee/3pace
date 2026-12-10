import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { exportDocToPdf, isolateTemplateHtml, TEMPLATE_EXPORT_CSP } from "../runtime/pdf-export.ts";

/**
 * Astra round 3 · #2: the CSP must be EFFECTIVE, not merely present as a string. A template that carries the exact
 * CSP meta text in a comment (or anywhere non-effective) must still be rendered — both the Chrome PDF and the JSON
 * `htmlFallback` — under a server-built document head whose CSP is parsed before any template content.
 */
const CHROME = ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/Applications/Chromium.app/Contents/MacOS/Chromium"].find((p) => fs.existsSync(p));
const META = `<meta http-equiv="Content-Security-Policy" content="${TEMPLATE_EXPORT_CSP}">`;

let server: http.Server;
let base = "";
const hits: string[] = [];
beforeAll(async () => {
  server = http.createServer((req, res) => {
    hits.push(req.url ?? "");
    res.writeHead(204);
    res.end();
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => server.close());

const decoys = () => [
  `<!DOCTYPE html><!-- ${META} --><html><head><title>T</title></head><body><p>账单</p>` +
    `<img src="${base}/leak/comment-img"><script>fetch("${base}/leak/comment-fetch")</script></body></html>`,
  `<html><head><title>T</title></head><body><p>账单</p><textarea>${META}</textarea>` +
    `<img src="${base}/leak/textarea-img"><script>fetch("${base}/leak/textarea-fetch")</script></body></html>`,
  `<script>fetch("${base}/leak/pre-doctype")</script><!DOCTYPE html>${META}<p>x</p><img src="${base}/leak/pre-img">`,
];

let dir = "";
const savedDisable = process.env.THREE_PACE_DISABLE_CHROME_PDF;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "tp-tpl-csp-"));
  hits.length = 0;
});
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  if (savedDisable === undefined) delete process.env.THREE_PACE_DISABLE_CHROME_PDF;
  else process.env.THREE_PACE_DISABLE_CHROME_PDF = savedDisable;
});

describe("isolateTemplateHtml · server-built head", () => {
  it("always starts with the server doctype + CSP meta, whatever the template contains", () => {
    for (const html of decoys()) {
      const out = isolateTemplateHtml(html);
      expect(out.startsWith(`<!DOCTYPE html><html><head><meta charset="utf-8">${META}`)).toBe(true);
    }
  });
  it("idempotent: isolating twice does not stack heads", () => {
    const once = isolateTemplateHtml(decoys()[0]!);
    expect(isolateTemplateHtml(once)).toBe(once);
  });
});

/** Loads an HTML file in real headless Chrome (mock keychain, throwaway profile) and lets scripts / images run. */
async function loadInChrome(file: string): Promise<void> {
  const profile = fs.mkdtempSync(path.join(dir, "prof-"));
  const child = spawn(CHROME!, [
    "--headless=new", "--disable-gpu", "--no-first-run", "--no-default-browser-check",
    "--use-mock-keychain", "--password-store=basic", `--user-data-dir=${profile}`,
    "--virtual-time-budget=3000", "--dump-dom", `file://${file}`,
  ], { stdio: ["ignore", "pipe", "pipe"] });
  child.stdout.resume();
  child.stderr.resume();
  await new Promise<void>((resolve) => {
    const t = setTimeout(() => { child.kill("SIGKILL"); resolve(); }, 20_000);
    child.on("exit", () => { clearTimeout(t); resolve(); });
  });
}

describe.skipIf(!CHROME)("template export · CSP effective in real Chrome", () => {
  it("PDF render: decoy CSP strings do not disable isolation (zero requests)", async () => {
    delete process.env.THREE_PACE_DISABLE_CHROME_PDF;
    for (const [i, content] of decoys().entries()) {
      const r = await exportDocToPdf(dir, { id: `tpl${i}`, title: "模板", kind: "pdf_template", content } as never, {});
      expect(r.engine).toBe("chrome_pdf");
    }
    expect(hits.filter((h) => h.startsWith("/leak"))).toEqual([]);
  }, 90_000);

  it("JSON fallback: htmlFallback opened in a browser makes zero requests", async () => {
    process.env.THREE_PACE_DISABLE_CHROME_PDF = "1";
    for (const [i, content] of decoys().entries()) {
      const r = await exportDocToPdf(dir, { id: `fb${i}`, title: "模板", kind: "pdf_template", content } as never, {});
      expect(r.engine).toBe("html_only");
      const f = path.join(dir, `fallback-${i}.html`);
      fs.writeFileSync(f, r.htmlFallback!);
      await loadInChrome(f);
    }
    expect(hits.filter((h) => h.startsWith("/leak"))).toEqual([]);
  }, 90_000);

  it("control: the same decoy loaded raw does reach the network (probe is sensitive)", async () => {
    const f = path.join(dir, "raw.html");
    fs.writeFileSync(f, decoys()[0]!);
    await loadInChrome(f);
    expect(hits.filter((h) => h.startsWith("/leak")).length).toBeGreaterThan(0);
  }, 30_000);
});
