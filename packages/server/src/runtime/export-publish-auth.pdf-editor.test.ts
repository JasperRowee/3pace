import fs from "node:fs";
import type { IncomingMessage } from "node:http";
import os from "node:os";
import path from "node:path";
import type { DocItem } from "@3pace/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Astra round 2 · #2 / #3.
 * #2 Export output isolation: Chrome writes into a private per-render temp dir; only a freshly produced, validated
 *    PDF is published — atomically, exclusively (never over an existing file, never through a symlink) — under a
 *    unique attachment name. A failed render can never be reported as success because an older same-name PDF
 *    exists, and never deletes that older artifact.
 * #3 `/api/docs/:id/export-pdf` authorizes the caller for the target doc (read access + project export policy)
 *    BEFORE reading the template, resolving attachments or writing any output.
 */
vi.mock("./pdf-template-render.ts", async (importOriginal) => {
  const mod = await importOriginal<typeof import("./pdf-template-render.ts")>();
  return {
    ...mod,
    // route tests never spawn a real Chrome: exercise authorization + the html fallback
    exportPdfTemplateToPdf: (dataDir: string, doc: DocItem, opts: { html?: string; filename?: string }) =>
      mod.exportPdfTemplateToPdf(dataDir, doc, opts, { chromePath: null }),
  };
});

const { exportPdfTemplateToPdf, renderHtmlToPdfFile } = await vi.importActual<typeof import("./pdf-template-render.ts")>(
  "./pdf-template-render.ts",
);
const { startThreePaceServer } = await import("../index.ts");

type Exec = (bin: string, args: string[], opts: { timeout: number }) => Promise<unknown>;
const pdfArg = (args: string[]) => args.find((a) => a.startsWith("--print-to-pdf="))!.slice("--print-to-pdf=".length);
const writingExec =
  (body: string, seen?: string[]): Exec =>
  async (_bin, args) => {
    const out = pdfArg(args);
    seen?.push(out);
    fs.writeFileSync(out, body);
  };
const tplDoc = { id: "doc_tpl", kind: "pdf_template", title: "合同", content: "{}" } as unknown as DocItem;

let tmp: string;
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "tp-pdf-publish-"));
});
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));

describe("renderHtmlToPdfFile · private temp output, validated exclusive publish", () => {
  it("Chrome never writes the final path: output goes to a private temp dir and is published only after validation", async () => {
    const final = path.join(tmp, "out.pdf");
    const seen: string[] = [];
    const ok = await renderHtmlToPdfFile("<p>x</p>", final, {
      chromePath: "/bin/chrome",
      exec: async (_b, args) => {
        const out = pdfArg(args);
        seen.push(out);
        expect(path.dirname(out)).not.toBe(tmp);
        expect(fs.existsSync(final)).toBe(false);
        fs.writeFileSync(out, "%PDF-1.7 fresh");
      },
    });
    expect(ok).toBe(true);
    expect(fs.readFileSync(final, "utf8")).toBe("%PDF-1.7 fresh");
    expect(fs.existsSync(path.dirname(seen[0]!))).toBe(false); // temp output dir removed
    expect(fs.readdirSync(tmp)).toEqual(["out.pdf"]); // no staging leftovers
  });

  it("a failed render is NOT success just because an older same-name PDF exists, and the old file is kept", async () => {
    const final = path.join(tmp, "合同.pdf");
    fs.writeFileSync(final, "%PDF-1.4 OLD ARTIFACT");
    const diagnostics: Array<{ stage: string }> = [];
    const ok = await renderHtmlToPdfFile("<p>x</p>", final, {
      chromePath: "/bin/chrome",
      onDiagnostic: (d) => diagnostics.push(d),
      exec: async () => {
        throw Object.assign(new Error("Command failed"), { code: 1, stderr: "crash" });
      },
    });
    expect(ok).toBe(false);
    expect(fs.readFileSync(final, "utf8")).toBe("%PDF-1.4 OLD ARTIFACT");
    // refused before spending a Chrome run: the destination can never be published
    expect(diagnostics.map((d) => d.stage)).toEqual(["publish_refused"]);
  });

  it("when Chrome produces nothing, the failure is reported (no_pdf) and nothing is published", async () => {
    const final = path.join(tmp, "none.pdf");
    const diagnostics: Array<{ stage: string }> = [];
    const ok = await renderHtmlToPdfFile("<p>x</p>", final, {
      chromePath: "/bin/chrome",
      onDiagnostic: (d) => diagnostics.push(d),
      exec: async () => {
        throw Object.assign(new Error("Command failed"), { code: 1, stderr: "crash" });
      },
    });
    expect(ok).toBe(false);
    expect(fs.existsSync(final)).toBe(false);
    expect(diagnostics.map((d) => d.stage)).toEqual(["chrome_exit", "no_pdf"]);
  });

  it("never overwrites an existing destination (protects prior artifacts)", async () => {
    const final = path.join(tmp, "合同.pdf");
    fs.writeFileSync(final, "%PDF-1.4 OLD ARTIFACT");
    const diagnostics: Array<{ stage: string }> = [];
    const ok = await renderHtmlToPdfFile("<p>x</p>", final, {
      chromePath: "/bin/chrome",
      exec: writingExec("%PDF-1.7 NEW"),
      onDiagnostic: (d) => diagnostics.push(d),
    });
    expect(ok).toBe(false);
    expect(fs.readFileSync(final, "utf8")).toBe("%PDF-1.4 OLD ARTIFACT");
    expect(diagnostics.map((d) => d.stage)).toContain("publish_refused");
  });

  it("refuses a symlinked destination or a symlinked output directory (nothing written through the link)", async () => {
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), "tp-pdf-outside-"));
    try {
      const victim = path.join(outside, "victim.pdf");
      fs.writeFileSync(victim, "%PDF-1.4 VICTIM");
      const link = path.join(tmp, "link.pdf");
      fs.symlinkSync(victim, link);
      expect(await renderHtmlToPdfFile("<p>x</p>", link, { chromePath: "/bin/chrome", exec: writingExec("%PDF-1.7 EVIL") })).toBe(false);
      expect(fs.readFileSync(victim, "utf8")).toBe("%PDF-1.4 VICTIM");

      const linkedDir = path.join(tmp, "linked-dir");
      fs.symlinkSync(outside, linkedDir);
      expect(
        await renderHtmlToPdfFile("<p>x</p>", path.join(linkedDir, "new.pdf"), { chromePath: "/bin/chrome", exec: writingExec("%PDF-1.7 EVIL") }),
      ).toBe(false);
      expect(fs.existsSync(path.join(outside, "new.pdf"))).toBe(false);
    } finally {
      fs.rmSync(outside, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  });

  it("a non-PDF or partial output is never published; a retry then succeeds", async () => {
    const final = path.join(tmp, "retry.pdf");
    expect(await renderHtmlToPdfFile("<p>x</p>", final, { chromePath: "/bin/chrome", exec: writingExec("<html>partial") })).toBe(false);
    expect(fs.existsSync(final)).toBe(false);
    expect(await renderHtmlToPdfFile("<p>x</p>", final, { chromePath: "/bin/chrome", exec: writingExec("%PDF-1.7 ok") })).toBe(true);
    expect(fs.readFileSync(final, "utf8")).toBe("%PDF-1.7 ok");
  });
});

describe("exportPdfTemplateToPdf · unique per-export attachment", () => {
  const attachments = () => path.join(tmp, "attachments");

  it("an old same-name export is neither returned as this export's result nor deleted when Chrome fails", async () => {
    fs.mkdirSync(attachments());
    const old = path.join(attachments(), "合同.pdf");
    fs.writeFileSync(old, "%PDF-1.4 OLD EXPORT");
    const out = await exportPdfTemplateToPdf(tmp, tplDoc, { html: "<p>x</p>", filename: "合同.pdf" }, {
      chromePath: "/bin/chrome",
      exec: async () => {
        throw new Error("boom");
      },
    });
    expect(out.engine).toBe("html_only");
    expect(out.url).toBeNull();
    expect(out.pdfBuffer).toBeNull();
    expect(fs.readFileSync(old, "utf8")).toBe("%PDF-1.4 OLD EXPORT");
  });

  it("concurrent same-name exports publish distinct files and never clobber each other or older artifacts", async () => {
    fs.mkdirSync(attachments());
    fs.writeFileSync(path.join(attachments(), "合同.pdf"), "%PDF-1.4 OLD EXPORT");
    let n = 0;
    const exec: Exec = async (_b, args) => {
      const body = `%PDF-1.7 render-${++n}`;
      await new Promise((r) => setTimeout(r, 5));
      fs.writeFileSync(pdfArg(args), body);
    };
    const [a, b] = await Promise.all([
      exportPdfTemplateToPdf(tmp, tplDoc, { html: "<p>a</p>", filename: "合同.pdf" }, { chromePath: "/bin/chrome", exec }),
      exportPdfTemplateToPdf(tmp, tplDoc, { html: "<p>b</p>", filename: "合同.pdf" }, { chromePath: "/bin/chrome", exec }),
    ]);
    for (const r of [a, b]) {
      expect(r.engine).toBe("chrome_pdf");
      expect(r.filename).toBe("合同.pdf");
      expect(r.url).toMatch(/^\/api\/attachments\/att_[a-f0-9]+\/%E5%90%88%E5%90%8C\.pdf$/);
      expect(path.dirname(r.filePath!)).toBe(attachments());
    }
    expect(a.url).not.toBe(b.url);
    expect(new Set([fs.readFileSync(a.filePath!, "utf8"), fs.readFileSync(b.filePath!, "utf8")])).toEqual(
      new Set(["%PDF-1.7 render-1", "%PDF-1.7 render-2"]),
    );
    expect(fs.readFileSync(path.join(attachments(), "合同.pdf"), "utf8")).toBe("%PDF-1.4 OLD EXPORT");
  });
});

describe("/api/docs/:id/export-pdf · per-document authorization before any output", () => {
  let dataDir: string;
  let srv: Awaited<ReturnType<typeof startThreePaceServer>>;
  const outputs = () => {
    const dir = path.join(dataDir, "attachments");
    return fs.existsSync(dir) ? fs.readdirSync(dir) : [];
  };

  beforeEach(async () => {
    process.env.THREE_PACE_TEST_MODE = "1";
    process.env.THREE_PACE_DEMO_SEED = "0";
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "tp-pdf-export-auth-"));
    srv = await startThreePaceServer({ port: 0, host: "127.0.0.1", dataDir });
    srv.server.prependListener("request", (req: IncomingMessage) => {
      const ip = req.headers["x-test-lan-ip"];
      if (typeof ip === "string") Object.defineProperty(req.socket, "remoteAddress", { value: ip, configurable: true });
    });
  });
  afterEach(async () => {
    await srv.close();
    fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  function addDoc(extra: Partial<DocItem> & { id: string }): DocItem {
    return srv.store.mutate("t_add_doc", (snap) => {
      const d = {
        kind: "pdf_template",
        title: "保密合同",
        ownerId: snap.me.id,
        content: JSON.stringify({ customHtml: "<h1>SECRET-TEMPLATE-BODY</h1>" }),
        createdAt: 1,
        updatedAt: 1,
        grants: [],
        visibility: "private",
        ...extra,
      };
      snap.docs.unshift(d as never);
      return d as unknown as DocItem;
    });
  }
  function addProject(allowMemberExport: boolean): string {
    return srv.store.mutate("t_add_project", (snap) => {
      const p = {
        id: "proj_locked",
        name: "锁定项目",
        contentPolicy: {
          allowMemberDocEdit: true,
          allowMemberSheetWrite: true,
          allowMemberMiniAppWrite: true,
          allowMemberExport,
          allowExternalShare: false,
        },
        createdAt: 1,
        updatedAt: 1,
      };
      snap.projects.push(p as never);
      return p.id;
    });
  }
  const exportPdf = (docId: string, headers: Record<string, string> = {}, body: Record<string, unknown> = {}) =>
    fetch(`${srv.baseUrl}/api/docs/${docId}/export-pdf?download=1`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...headers },
      body: JSON.stringify(body),
    });

  it("an unpaired LAN caller gets PAIRING_REQUIRED and no output is produced", async () => {
    const doc = addDoc({ id: "doc_tpl_lan" });
    const res = await exportPdf(doc.id, { "x-test-lan-ip": "192.168.1.50" });
    expect(res.status).toBe(401);
    const text = await res.text();
    expect(text).toContain("PAIRING_REQUIRED");
    expect(text).not.toContain("SECRET-TEMPLATE-BODY");
    expect(outputs()).toEqual([]);
  });

  it("a project that forbids member export blocks a non-owner with an ActionCard (never a silent 403) and writes nothing", async () => {
    const projectId = addProject(false);
    const doc = addDoc({ id: "doc_tpl_remote", projectId, ownerId: "u_friend", ownerNodeId: "node_friend", isRemoteShared: true, visibility: "shared" } as never);
    const res = await exportPdf(doc.id);
    expect(res.status).toBe(200);
    const json = (await res.json()) as { ok: boolean; status?: string; code?: string; actionCard?: { id: string } };
    expect(json.ok).toBe(false);
    expect(json.status).toBe("confirmation_required");
    expect(json.code).toBe("FORBIDDEN_NEEDS_APPROVAL");
    expect(json.actionCard?.id).toBeTruthy();
    expect(JSON.stringify(json)).not.toContain("SECRET-TEMPLATE-BODY");
    expect(outputs()).toEqual([]);
  });

  it("denied HTTP exports (LAN unpaired, project lock) never open a referenced attachment and write no artifact", async () => {
    const attDir = path.join(dataDir, "attachments");
    fs.mkdirSync(attDir, { recursive: true });
    fs.writeFileSync(path.join(attDir, "att_ref-logo.png"), Buffer.from("89504e470d0a1a0a", "hex"));
    const img = `<h1>SECRET-TEMPLATE-BODY</h1><img src="/api/attachments/att_ref/logo.png">`;
    const projectId = addProject(false);
    const lan = addDoc({ id: "doc_tpl_lan_img", content: JSON.stringify({ customHtml: img }) } as never);
    const locked = addDoc({ id: "doc_tpl_locked_img", projectId, ownerId: "u_friend", ownerNodeId: "node_friend", isRemoteShared: true, visibility: "shared", content: JSON.stringify({ customHtml: img }) } as never);
    const spy = vi.spyOn(fs, "openSync");
    const r1 = await exportPdf(lan.id, { "x-test-lan-ip": "192.168.1.50" }, { html: img });
    expect(r1.status).toBe(401);
    const r2 = await exportPdf(locked.id, {}, { html: img });
    expect(((await r2.json()) as { code?: string }).code).toBe("FORBIDDEN_NEEDS_APPROVAL");
    expect(spy.mock.calls.filter((c) => String(c[0]).includes("att_ref-logo.png"))).toHaveLength(0);
    expect(outputs()).toEqual(["att_ref-logo.png"]);
    expect(fs.existsSync(path.join(dataDir, "export-artifacts.json"))).toBe(false);
    spy.mockRestore();
  });

  it("the owner may export their own template in the same locked project", async () => {
    const projectId = addProject(false);
    const doc = addDoc({ id: "doc_tpl_own", projectId });
    const res = await exportPdf(doc.id);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toMatch(/^text\/html/); // html fallback (no Chrome in this test)
    expect(await res.text()).toContain("Content-Security-Policy");
  });
});
