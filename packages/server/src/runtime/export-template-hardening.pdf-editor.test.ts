import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { DocItem } from "@3pace/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Astra rework #2: the server is the trust boundary for pdf_template export. `/api/docs/:id/export-pdf` must
 * route pdf_template docs to the hardened template renderer and clean RAW request HTML itself (no reliance on
 * the desktop's client-side hardening): scripts / handlers / remote + file:// URLs stripped, CSP injected,
 * attachment images inlined only from the real attachments dir, rendering offline.
 */
const calls: Array<{ docId: string; html?: string }> = [];
vi.mock("./pdf-template-render.ts", async (importOriginal) => {
  const mod = await importOriginal<typeof import("./pdf-template-render.ts")>();
  return {
    ...mod,
    exportPdfTemplateToPdf: (dataDir: string, doc: DocItem, opts: { html?: string; filename?: string }) => {
      calls.push({ docId: doc.id, html: opts.html });
      // no Chrome in this test: exercise the server-side hardening and the html fallback
      return mod.exportPdfTemplateToPdf(dataDir, doc, opts, { chromePath: null });
    },
  };
});

// unit tests use the real implementation; only the route below goes through the recording wrapper
const { exportPdfTemplateToPdf, PRINT_CSP } = await vi.importActual<typeof import("./pdf-template-render.ts")>("./pdf-template-render.ts");
const { startThreePaceServer } = await import("../index.ts");

const PNG = Buffer.from("89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8cfc0f01f0005000201ffa3e5b6d40000000049454e44ae426082", "hex");

const RAW = `<html><head><title>合同</title><link rel="stylesheet" href="https://evil.example/x.css"></head><body>
<h1>采购合同 ACME</h1>
<img src="/api/attachments/att_logo/logo.png">
<img src="/api/attachments/../../etc/hosts">
<img src="file:///etc/hosts"><img src="https://evil.example/beacon.png">
<div style="background:url(https://evil.example/css)">bg</div>
<script>fetch("https://evil.example/script")</script><img src="x" onerror="fetch('https://evil.example/h')">
<a href="javascript:alert(1)">x</a><iframe src="https://evil.example"></iframe>
</body></html>`;

let dataDir: string;
beforeEach(() => {
  calls.length = 0;
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "tp-pdf-tpl-export-"));
  fs.mkdirSync(path.join(dataDir, "attachments"));
  fs.writeFileSync(path.join(dataDir, "attachments", "att_logo-logo.png"), PNG);
});
afterEach(() => fs.rmSync(dataDir, { recursive: true, force: true }));

const tplDoc = { id: "doc_tpl", kind: "pdf_template", title: "合同", content: "{}" } as unknown as DocItem;

function expectHardened(html: string) {
  expect(html).toContain(PRINT_CSP);
  expect(html.indexOf(PRINT_CSP)).toBeLessThan(html.indexOf("<title>") === -1 ? Infinity : html.indexOf("<title>"));
  for (const bad of ["<script", "onerror", "javascript:", "<iframe", "evil.example", "file://", "etc/hosts", "<link"]) expect(html).not.toContain(bad);
  expect(html).toContain(`data:image/png;base64,${PNG.toString("base64")}`);
  expect(html).toContain("采购合同 ACME");
}

describe("exportPdfTemplateToPdf hardens on the server", () => {
  it("raw HTML is cleaned and attachments inlined before Chrome sees it; the PDF is stored as an attachment", async () => {
    let seen = "";
    const out = await exportPdfTemplateToPdf(dataDir, tplDoc, { html: RAW, filename: "合同.pdf" }, {
      chromePath: "/bin/chrome",
      exec: async (_b, args) => {
        seen = fs.readFileSync(decodeURI(args.at(-1)!.replace(/^file:\/\//, "")), "utf8");
        fs.writeFileSync(args.find((a) => a.startsWith("--print-to-pdf="))!.slice(15), "%PDF-1.7 ok");
      },
    });
    expectHardened(seen);
    expect(out).toMatchObject({ ok: true, engine: "chrome_pdf" });
    expect(out.url).toMatch(/^\/api\/attachments\//);
    expect(fs.readFileSync(out.filePath!).subarray(0, 5).toString()).toBe("%PDF-");
  });

  it("without Chrome the html fallback is the hardened document, never the raw input", async () => {
    const out = await exportPdfTemplateToPdf(dataDir, tplDoc, { html: RAW }, { chromePath: null });
    expect(out.engine).toBe("html_only");
    expectHardened(out.htmlFallback!);
    expectHardened(out.html);
  });

  it("with no html in the request it renders the template's own pages", async () => {
    const doc = { ...tplDoc, content: JSON.stringify({ mode: "custom_html", customHtml: "<p>模板正文 {{客户}}</p><script>x()</script>" }) } as DocItem;
    const out = await exportPdfTemplateToPdf(dataDir, doc, {}, { chromePath: null });
    expect(out.html).toContain("模板正文");
    expect(out.html).not.toContain("<script");
    expect(out.html).toContain(PRINT_CSP);
  });
});

describe("/api/docs/:id/export-pdf routes pdf_template to the hardened renderer", () => {
  it("raw un-hardened request HTML is cleaned by the server", async () => {
    process.env.THREE_PACE_TEST_MODE = "1";
    process.env.THREE_PACE_DEMO_SEED = "0";
    const srv = await startThreePaceServer({ port: 0, host: "127.0.0.1", dataDir });
    try {
      srv.store.mutate("t", (snap) => {
        snap.docs.unshift({ ...tplDoc, ownerId: snap.me.id, grants: [], visibility: "private", createdAt: 1, updatedAt: 1 } as never);
      });
      const res = await fetch(`${srv.baseUrl}/api/docs/doc_tpl/export-pdf`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ html: RAW, filename: "合同.pdf" }),
      });
      const json = (await res.json()) as { ok: boolean; engine: string; htmlFallback?: string };
      expect(calls).toEqual([{ docId: "doc_tpl", html: RAW }]);
      expect(json).toMatchObject({ ok: true, engine: "html_only" });
      expectHardened(json.htmlFallback!);
    } finally {
      await srv.close();
    }
  });
});
