import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  PRINT_CSP,
  applyPdfTemplateOverrides,
  bindTemplateVariables,
  buildHeadlessChromeArgs,
  detectHeadlessChromePath,
  expandBatchPages,
  hardenPrintableHtml,
  inlineAttachmentImages,
  parsePdfTemplateDocument,
  renderHtmlToPdfFile,
} from "./pdf-template-render.ts";

let tmp: string;
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "3pace-pdf-editor-test-"));
});
afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

describe("hardenPrintableHtml", () => {
  it("injects a strict CSP first in <head> and strips active content", () => {
    const out = hardenPrintableHtml(
      `<!DOCTYPE html><html><head><title>t</title><meta http-equiv="Content-Security-Policy" content="default-src *"><link rel="stylesheet" href="https://cdn/x.css"><base href="file:///"></head>` +
        `<body onload="x()"><script>fetch('file:///etc/passwd')</script><img src="file:///Users/me/secret.png" onerror="y()"><a href="javascript:z()">a</a><iframe src="file:///etc/hosts"></iframe><object data="x"></object><p>ok</p></body></html>`,
    );
    expect(out.indexOf(PRINT_CSP)).toBeGreaterThan(-1);
    expect(out.indexOf("Content-Security-Policy")).toBeLessThan(out.indexOf("<title>"));
    expect(out.match(/Content-Security-Policy/g)).toHaveLength(1);
    expect(PRINT_CSP).toMatch(/default-src 'none'/);
    expect(PRINT_CSP).toMatch(/img-src data:/);
    expect(PRINT_CSP).not.toMatch(/script-src/);
    expect(out).not.toMatch(/<script|\son\w+=|javascript:|<iframe|<object|<link|<base|file:\/\//i);
    expect(out).toContain("<p>ok</p>");
  });

  it("wraps fragments in a full document", () => {
    const out = hardenPrintableHtml("<p>frag</p>");
    expect(out).toMatch(/^<!DOCTYPE html>/i);
    expect(out).toContain(PRINT_CSP);
    expect(out).toContain("<p>frag</p>");
  });
});

describe("inlineAttachmentImages", () => {
  it("inlines raster images from the attachments dir and drops traversal / unknown / remote sources", () => {
    const att = path.join(tmp, "attachments");
    fs.mkdirSync(att);
    fs.writeFileSync(path.join(att, "att_1-seal.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    fs.writeFileSync(path.join(tmp, "secret.png"), "secret");
    const html = [
      `<img src="/api/attachments/att_1/seal.png">`,
      `<img src="/api/attachments/att_1/..%2F..%2Fsecret.png">`,
      `<img src="/api/attachments/missing/x.png">`,
      `<img src="https://evil.example/t.png">`,
      `<img src="data:image/png;base64,AAAA">`,
    ].join("");
    const out = inlineAttachmentImages(html, att);
    expect(out).toContain(`src="data:image/png;base64,${Buffer.from([0x89, 0x50, 0x4e, 0x47]).toString("base64")}"`);
    expect(out).not.toContain("secret");
    expect(out).not.toContain("evil.example");
    expect(out).not.toContain("/api/attachments/");
    expect(out).toContain(`src="data:image/png;base64,AAAA"`);
  });
});

describe("inlineAttachmentImages · symlink / type hardening (Astra rework #1)", () => {
  it("never follows a symlink out of the attachments dir (file or directory link)", () => {
    const att = path.join(tmp, "attachments");
    fs.mkdirSync(att);
    const outside = path.join(tmp, "outside.png");
    fs.writeFileSync(outside, Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47]), Buffer.from("TOPSECRET")]));
    fs.symlinkSync(outside, path.join(att, "att_2-logo.png"));
    const out = inlineAttachmentImages(`<img src="/api/attachments/att_2/logo.png">`, att);
    expect(out).not.toContain("data:");
    expect(out).not.toContain(Buffer.from("TOPSECRET").toString("base64").slice(0, 8));
    // hard link to a file outside the dir is refused too
    fs.linkSync(outside, path.join(att, "att_3-seal.png"));
    expect(inlineAttachmentImages(`<img src="/api/attachments/att_3/seal.png">`, att)).not.toContain("data:");
  });

  it("an attachments dir that is itself a symlink resolves to its real root; bytes must match the image type", () => {
    const real = path.join(tmp, "real-att");
    fs.mkdirSync(real);
    fs.writeFileSync(path.join(real, "att_1-seal.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a]));
    fs.writeFileSync(path.join(real, "att_4-fake.png"), "<svg onload=alert(1)>");
    fs.symlinkSync(real, path.join(tmp, "att-link"));
    const out = inlineAttachmentImages(
      `<img src="/api/attachments/att_1/seal.png"><img src="/api/attachments/att_4/fake.png">`,
      path.join(tmp, "att-link"),
    );
    expect(out.match(/data:image\/png/g)).toHaveLength(1);
    expect(out).not.toContain(Buffer.from("<svg").toString("base64"));
  });
});

describe("variables & batch", () => {
  const html = "<!DOCTYPE html><html><head><style>.a{}</style></head><body><h1>{{客户}}</h1><p>{{金额}}</p></body></html>";

  it("binds {{fields}} with escaping and blanks missing ones", () => {
    expect(bindTemplateVariables("<b>{{x}}</b>{{y}}", { x: `<script>"&'` })).toBe("<b>&lt;script&gt;&quot;&amp;&#39;</b>");
  });

  it("applies overrides.variables to custom HTML pages", () => {
    const parsed = parsePdfTemplateDocument(JSON.stringify({ version: 1, mode: "custom_html", customHtml: html }));
    const page = applyPdfTemplateOverrides(parsed.pages[0]!.data, { variables: { 客户: "ACME", 金额: 100 } });
    expect(page.customHtml).toContain("<h1>ACME</h1>");
    expect(page.customHtml).toContain("<p>100</p>");
  });

  it("falls back to the template's saved layout.variables", () => {
    const parsed = parsePdfTemplateDocument(
      JSON.stringify({ version: 1, mode: "custom_html", customHtml: html, layout: { v: 1, variables: { 客户: "Saved" } } }),
    );
    const page = applyPdfTemplateOverrides(parsed.pages[0]!.data, {}, parsed.layout);
    expect(page.customHtml).toContain("<h1>Saved</h1>");
  });

  it("expands overrides.batch rows into one page each (chat-filled batch output)", () => {
    const parsed = parsePdfTemplateDocument(JSON.stringify({ version: 1, mode: "custom_html", customHtml: html }));
    const pages = expandBatchPages([parsed.pages[0]!.data], { batch: [{ 客户: "A" }, { 客户: "B" }, { 客户: "<C>" }] });
    expect(pages).toHaveLength(3);
    expect(pages.map((p) => p.customHtml?.match(/<h1>(.*?)<\/h1>/)?.[1])).toEqual(["A", "B", "&lt;C&gt;"]);
    expect(expandBatchPages([parsed.pages[0]!.data], { batch: Array.from({ length: 500 }, () => ({})) })).toHaveLength(200);
    expect(expandBatchPages([parsed.pages[0]!.data], {})).toHaveLength(1);
  });
});

describe("headless Chrome invocation", () => {
  it("uses a throwaway profile and blocks the network (scripts are blocked by CSP, not a flag)", () => {
    const args = buildHeadlessChromeArgs({ htmlPath: "/t/in.html", pdfPath: "/t/out.pdf", userDataDir: "/t/profile" });
    expect(args).toContain("--user-data-dir=/t/profile");
    // `--blink-settings=scriptEnabled=false` makes new-headless print-to-pdf emit nothing (verified on Chrome 14x).
    expect(args.some((a) => a.startsWith("--blink-settings"))).toBe(false);
    expect(args).toContain("--proxy-server=http://127.0.0.1:9");
    expect(args.some((a) => a.startsWith("--host-resolver-rules=MAP * ~NOTFOUND"))).toBe(true);
    expect(args).toContain("--no-pdf-header-footer");
    expect(args).toContain("--print-to-pdf=/t/out.pdf");
    expect(args[args.length - 1]).toBe("file:///t/in.html");
  });

  it("writes hardened HTML into an isolated temp dir, passes a temp profile and cleans up", async () => {
    let seenHtml = "";
    let seenDir = "";
    const exec = vi.fn(async (_bin: string, args: string[]) => {
      const htmlPath = decodeURI(args[args.length - 1]!.replace(/^file:\/\//, ""));
      seenHtml = fs.readFileSync(htmlPath, "utf8");
      seenDir = path.dirname(htmlPath);
      expect(fs.readdirSync(seenDir).sort()).toEqual(["template.html"]);
      const profile = args.find((a) => a.startsWith("--user-data-dir="))!.slice("--user-data-dir=".length);
      expect(path.dirname(profile)).not.toBe(seenDir);
      const out = args.find((a) => a.startsWith("--print-to-pdf="))!.slice("--print-to-pdf=".length);
      fs.writeFileSync(out, "%PDF-1.4 fake");
    });
    const out = path.join(tmp, "out.pdf");
    const ok = await renderHtmlToPdfFile("<script>x()</script><p>hi</p>", out, { chromePath: "/bin/chrome", exec });
    expect(ok).toBe(true);
    expect(exec).toHaveBeenCalledTimes(1);
    expect(seenHtml).toContain(PRINT_CSP);
    expect(seenHtml).not.toContain("<script");
    expect(fs.existsSync(seenDir)).toBe(false);
  });

  it("returns false when Chrome is missing, fails or produces a non-PDF", async () => {
    const out = path.join(tmp, "out.pdf");
    expect(await renderHtmlToPdfFile("<p>x</p>", out, { chromePath: null })).toBe(false);
    expect(await renderHtmlToPdfFile("<p>x</p>", out, { chromePath: "/bin/chrome", exec: async () => Promise.reject(new Error("boom")) })).toBe(false);
    const bad = await renderHtmlToPdfFile("<p>x</p>", out, {
      chromePath: "/bin/chrome",
      exec: async (_b, args) => {
        fs.writeFileSync(args.find((a) => a.startsWith("--print-to-pdf="))!.slice(15), "<html>");
      },
    });
    expect(bad).toBe(false);
  });

  it("isolates Chrome from the user's login keychain / password store (headless exit watchdog)", () => {
    const args = buildHeadlessChromeArgs({ htmlPath: "/t/in.html", pdfPath: "/t/out.pdf", userDataDir: "/t/profile" });
    expect(args).toContain("--use-mock-keychain");
    expect(args).toContain("--password-store=basic");
  });

  it("accepts a valid PDF Chrome wrote before a non-zero exit, and keeps the child diagnostics", async () => {
    const out = path.join(tmp, "out.pdf");
    const diagnostics: Array<{ stage: string; code?: unknown; stderr?: string }> = [];
    const ok = await renderHtmlToPdfFile("<p>x</p>", out, {
      chromePath: "/bin/chrome",
      onDiagnostic: (d) => diagnostics.push(d),
      exec: async (_b, args) => {
        fs.writeFileSync(args.find((a) => a.startsWith("--print-to-pdf="))!.slice(15), "%PDF-1.7 real");
        throw Object.assign(new Error("Command failed"), { code: 2, stderr: "[watchdog] exit timeout\n" });
      },
    });
    expect(ok).toBe(true);
    expect(diagnostics).toEqual([expect.objectContaining({ stage: "chrome_exit", code: 2, stderr: expect.stringContaining("watchdog") })]);

    const diag2: Array<{ stage: string; code?: unknown; stderr?: string }> = [];
    const failed = await renderHtmlToPdfFile("<p>x</p>", path.join(tmp, "none.pdf"), {
      chromePath: "/bin/chrome",
      onDiagnostic: (d) => diag2.push(d),
      exec: async () => {
        throw Object.assign(new Error("Command failed"), { code: 1, stderr: "crashed" });
      },
    });
    expect(failed).toBe(false);
    expect(diag2).toEqual([expect.objectContaining({ stage: "chrome_exit", code: 1, stderr: "crashed" }), expect.objectContaining({ stage: "no_pdf" })]);
  });

  // Real Chrome smoke is opt-in (THREE_PACE_REAL_CHROME_TEST=1): in the parallel full suite a second headless
  // Chrome competes with v030's export test under load and both fall back to html_only.
  const chrome = process.env.THREE_PACE_REAL_CHROME_TEST === "1" ? detectHeadlessChromePath() : null;
  it.skipIf(!chrome)(
    "renders a real vector PDF with headless Chrome without loading local files",
    async () => {
      const out = path.join(tmp, "real.pdf");
      const ok = await renderHtmlToPdfFile(
        `<!DOCTYPE html><html><head><style>@page{size:A4;margin:0}</style></head><body><h1>Track 7</h1><img src="file:///etc/hosts"><script>document.body.innerHTML='pwned'</script></body></html>`,
        out,
      );
      expect(ok).toBe(true);
      const head = fs.readFileSync(out).subarray(0, 5).toString("ascii");
      expect(head).toBe("%PDF-");
    },
    40_000,
  );
});
