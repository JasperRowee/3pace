import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Bot } from "@3pace/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ThreePaceStore } from "../db.ts";
import { startThreePaceServer } from "../index.ts";
import { issueMcpSessionToken, MCP_SESSION_HEADER } from "./mcp-session.ts";
import { recordExportArtifact } from "./pdf-export-access.ts";
import { renderHtmlToPdfFile, renderPdfTemplateAndSend, setPublishRaceHookForTests } from "./pdf-template-render.ts";

/**
 * Track 7 final —
 *  #1a `/api/files/raw` serving an export artifact re-authorizes it exactly like the attachment download routes
 *      (GET / HEAD / Range), before the file is opened;
 *  #1b an inline image the render principal may not read refuses the WHOLE export before rendering (no silent drop):
 *      the attachment is never opened, no artifact, no record, no message;
 *  #2  the `.export-staging` directory gets the same symlink / trusted-root binding as the output directory.
 */
const PNG = Buffer.from(
  "89504e470d0a1a0a0000000d4948445200000001000000010806000000" + "1f15c4890000000d4944415478da63f8ffff3f0005fe02fea7d6a4c80000000049454e44ae426082",
  "hex",
);
const policy = (read: boolean) => ({ allowedCallers: ["*"], allowChatAndRead: read, allowDocAndSheetWrite: true, allowShellExecution: false, allowMiniAppWrite: false, allowBrowserControl: false, exposeOwnerPrivateMemoryInGroups: false });
const registryEntries = (dataDir: string): Record<string, unknown> => {
  const f = path.join(dataDir, "export-artifacts.json");
  return fs.existsSync(f) ? (JSON.parse(fs.readFileSync(f, "utf8")) as Record<string, unknown>) : {};
};
const opensOf = (spy: { mock: { calls: ArrayLike<unknown>[] } }, needle: string) => spy.mock.calls.filter((c) => String(c[0]).includes(needle)).length;
const pdfArg = (args: string[]) => args.find((a) => a.startsWith("--print-to-pdf="))!.slice("--print-to-pdf=".length);

let tmp: string;
beforeEach(() => {
  process.env.THREE_PACE_TEST_MODE = "1";
  process.env.THREE_PACE_DEMO_SEED = "0";
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "tp-export-final-")));
});
afterEach(() => {
  setPublishRaceHookForTests(null);
  vi.restoreAllMocks();
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

function seedStore(store: ThreePaceStore, tplHtml: string) {
  store.mutate("seed", (snap) => {
    for (const [id, read] of [["bot_noread", false], ["bot_reader", true]] as const) {
      snap.bots.push({ id, name: id, ownerId: snap.me.id, dmThreadId: `th_dm_${id}`, callPolicy: policy(read), skillIds: [], createdAt: 1 } as unknown as Bot);
      snap.threads.push({ id: `th_dm_${id}`, kind: "bot_dm", targetId: id, title: id, pinned: false, hidden: false, unreadCount: 0, lastMessagePreview: "", lastMessageAt: 0 } as never);
      snap.messagesByThread[`th_dm_${id}`] = [];
    }
    snap.docs.unshift({
      id: "doc_f", kind: "pdf_template", title: "报价", ownerId: snap.me.id, visibility: "shared",
      grants: [{ targetKind: "friend", targetId: "fr_collab", access: "write" }], createdAt: 1, updatedAt: 1,
      content: JSON.stringify({ mode: "custom_html", customHtml: tplHtml }),
    } as never);
  });
}

describe("#1a /api/files/raw · artifact download authorization (GET / HEAD / Range)", () => {
  let dataDir: string;
  let srv: Awaited<ReturnType<typeof startThreePaceServer>>;
  beforeEach(async () => {
    dataDir = path.join(tmp, "srv");
    fs.mkdirSync(dataDir);
    srv = await startThreePaceServer({ port: 0, host: "127.0.0.1", dataDir });
    seedStore(srv.store, "<h1>T</h1>");
    fs.mkdirSync(path.join(dataDir, "attachments"), { recursive: true });
    fs.writeFileSync(path.join(dataDir, "attachments", "att_out-成品.pdf"), "%PDF-1.4 SECRET-ARTIFACT-BYTES");
    recordExportArtifact(dataDir, "att_out-成品.pdf", { docId: "doc_f" });
  });
  afterEach(async () => {
    await srv.close();
  });
  const session = (botId: string) => ({ [MCP_SESSION_HEADER]: issueMcpSessionToken(botId, `th_dm_${botId}`) });
  const forms = () => [
    `path=${encodeURIComponent(path.join(dataDir, "attachments", "att_out-成品.pdf"))}`,
    `path=${encodeURIComponent("attachments/att_out-成品.pdf")}`,
  ];

  it("a bot that may not read: 403 on GET, HEAD and Range for every path form; the artifact is never opened", async () => {
    const streams = vi.spyOn(fs, "createReadStream");
    for (const q of forms()) {
      for (const [method, extra] of [["GET", {}], ["HEAD", {}], ["GET", { Range: "bytes=0-7" }]] as const) {
        const res = await fetch(`${srv.baseUrl}/api/files/raw?${q}`, { method, headers: { ...session("bot_noread"), ...extra } });
        expect(res.status, `${method} ${JSON.stringify(extra)} ${q}`).toBe(403);
        expect(await res.text()).not.toContain("SECRET-ARTIFACT");
      }
    }
    expect(opensOf(streams, "att_out-")).toBe(0);
  });

  it("a reading bot still gets the bytes (and a Range)", async () => {
    const full = await fetch(`${srv.baseUrl}/api/files/raw?${forms()[0]}`, { headers: session("bot_reader") });
    expect(full.status).toBe(200);
    expect(await full.text()).toContain("SECRET-ARTIFACT");
    const part = await fetch(`${srv.baseUrl}/api/files/raw?${forms()[1]}`, { headers: { ...session("bot_reader"), Range: "bytes=0-7" } });
    expect(part.status).toBe(206);
  });
});

describe("#1b inline image denied → the whole export is refused before rendering", () => {
  it("bot render: refused, attachment never opened, no artifact, no record, no message", async () => {
    const store = new ThreePaceStore(path.join(tmp, "d1"));
    seedStore(store, `<h1>T</h1><img src="/api/attachments/att_secret/s.png">`);
    const att = path.join(store.dataDir, "attachments");
    fs.mkdirSync(att, { recursive: true });
    fs.writeFileSync(path.join(att, "att_secret-s.png"), PNG);
    const opens = vi.spyOn(fs, "openSync");
    const reads = vi.spyOn(fs, "readFileSync");
    const exec = vi.fn(async (_b: string, args: string[]) => fs.writeFileSync(pdfArg(args), "%PDF-1.7\n%%EOF\n"));
    const res = await renderPdfTemplateAndSend(store, { docId: "doc_f", botId: "bot_reader", threadId: "th_dm_bot_reader", renderOptions: { chromePath: "/bin/chrome", exec } });
    expect(res.ok).toBe(false);
    expect(res.code).toBe("ATTACHMENT_IMAGE_DENIED");
    expect(exec).not.toHaveBeenCalled();
    expect(opensOf(opens, "att_secret-s.png") + opensOf(reads, "att_secret-s.png")).toBe(0);
    expect(fs.readdirSync(att).filter((f) => f !== "att_secret-s.png" && !f.startsWith("."))).toEqual([]);
    expect(registryEntries(store.dataDir)).toEqual({});
    expect(store.getSnapshot().messagesByThread.th_dm_bot_reader ?? []).toHaveLength(0);
    store.close();
  });

  it("HTTP export of request HTML naming a foreign attachment: refused, nothing opened or produced", async () => {
    const dataDir = path.join(tmp, "srv2");
    fs.mkdirSync(dataDir);
    const srv = await startThreePaceServer({ port: 0, host: "127.0.0.1", dataDir });
    try {
      seedStore(srv.store, "<h1>T</h1>");
      const att = path.join(dataDir, "attachments");
      fs.mkdirSync(att, { recursive: true });
      fs.writeFileSync(path.join(att, "att_secret-s.png"), PNG);
      const opens = vi.spyOn(fs, "openSync");
      const res = await fetch(`${srv.baseUrl}/api/docs/doc_f/export-pdf`, {
        method: "POST",
        headers: { "Content-Type": "application/json", [MCP_SESSION_HEADER]: issueMcpSessionToken("bot_reader", "th_dm_bot_reader") },
        body: JSON.stringify({ html: `<h1>T</h1><img src="/api/attachments/att_secret/s.png">` }),
      });
      const out = (await res.json()) as { ok: boolean; code?: string };
      expect(out.ok).toBe(false);
      expect(out.code).toBe("ATTACHMENT_IMAGE_DENIED");
      expect(opensOf(opens, "att_secret-s.png")).toBe(0);
      expect(fs.readdirSync(att).filter((f) => f !== "att_secret-s.png" && !f.startsWith("."))).toEqual([]);
      expect(registryEntries(dataDir)).toEqual({});
    } finally {
      await srv.close();
    }
  });
});

describe("#1c unsafe attachments dir + unreadable image → refused before any fallback (JSON and download=1)", () => {
  it("symlinked attachments dir and an image the caller may not read: ATTACHMENT_IMAGE_DENIED, no HTML body, nothing opened", async () => {
    const dataDir = path.join(tmp, "srv3");
    fs.mkdirSync(dataDir);
    const srv = await startThreePaceServer({ port: 0, host: "127.0.0.1", dataDir });
    try {
      seedStore(srv.store, "<h1>T</h1>");
      const outside = path.join(tmp, "outside-att");
      fs.mkdirSync(outside);
      fs.writeFileSync(path.join(outside, "att_secret-s.png"), PNG);
      fs.rmSync(path.join(dataDir, "attachments"), { recursive: true, force: true });
      fs.symlinkSync(outside, path.join(dataDir, "attachments"), "dir");
      const opens = vi.spyOn(fs, "openSync");
      const reads = vi.spyOn(fs, "readFileSync");
      for (const q of ["", "?download=1"]) {
        const res = await fetch(`${srv.baseUrl}/api/docs/doc_f/export-pdf${q}`, {
          method: "POST",
          headers: { "Content-Type": "application/json", [MCP_SESSION_HEADER]: issueMcpSessionToken("bot_reader", "th_dm_bot_reader") },
          body: JSON.stringify({ html: `<h1>BODY-MARK</h1><img src="/api/attachments/att_secret/s.png">` }),
        });
        expect(res.headers.get("content-type") ?? "", q).toContain("application/json");
        const text = await res.text();
        expect(text, q).not.toContain("BODY-MARK");
        const out = JSON.parse(text) as { ok: boolean; code?: string; htmlFallback?: string; engine?: string };
        expect(out.ok, q).toBe(false);
        expect(out.code, q).toBe("ATTACHMENT_IMAGE_DENIED");
        expect(out.htmlFallback, q).toBeUndefined();
        expect(out.engine, q).toBeUndefined();
      }
      expect(opensOf(opens, "att_secret-s.png") + opensOf(reads, "att_secret-s.png")).toBe(0);
      expect(fs.readdirSync(outside)).toEqual(["att_secret-s.png"]);
      expect(registryEntries(dataDir)).toEqual({});
    } finally {
      await srv.close();
    }
  });
});

describe("#2 .export-staging · symlink / root binding before anything is copied", () => {
  it("staging dir symlinked outside the root: refused; zero writes outside; no artifact", async () => {
    const root = path.join(tmp, "root");
    const att = path.join(root, "attachments");
    const outside = path.join(tmp, "outside-staging");
    fs.mkdirSync(att, { recursive: true });
    fs.mkdirSync(outside);
    fs.symlinkSync(outside, path.join(root, ".export-staging"), "dir");
    const ok = await renderHtmlToPdfFile("<p>x</p>", path.join(att, "x.pdf"), {
      chromePath: "/bin/chrome",
      exec: async (_b, args) => fs.writeFileSync(pdfArg(args), "%PDF-1.7\n%%EOF\n"),
      trustedRoot: root,
      onDiagnostic: () => {},
    });
    expect(ok).toBe(false);
    expect(fs.readdirSync(outside)).toEqual([]);
    expect(fs.readdirSync(att)).toEqual([]);
  });

  it("bot render with a symlinked staging dir: PUBLISH_REFUSED, nothing outside, no record, no message", async () => {
    const store = new ThreePaceStore(path.join(tmp, "d3"));
    seedStore(store, "<h1>T</h1>");
    const outside = path.join(tmp, "outside-staging2");
    fs.mkdirSync(outside);
    fs.mkdirSync(path.join(store.dataDir, "attachments"), { recursive: true });
    fs.symlinkSync(outside, path.join(store.dataDir, ".export-staging"), "dir");
    const res = await renderPdfTemplateAndSend(store, {
      docId: "doc_f", botId: "bot_reader", threadId: "th_dm_bot_reader",
      renderOptions: { chromePath: "/bin/chrome", exec: async (_b: string, args: string[]) => fs.writeFileSync(pdfArg(args), "%PDF-1.7\n%%EOF\n") },
    });
    expect(res.ok).toBe(false);
    expect(res.code).toBe("PUBLISH_REFUSED");
    expect(fs.readdirSync(outside)).toEqual([]);
    expect(fs.readdirSync(path.join(store.dataDir, "attachments")).filter((f) => !f.startsWith("."))).toEqual([]);
    expect(registryEntries(store.dataDir)).toEqual({});
    expect(store.getSnapshot().messagesByThread.th_dm_bot_reader ?? []).toHaveLength(0);
    store.close();
  });
});

describe("#2b .export-staging swapped AFTER validation → staging is bound to the validated directory identity", () => {
  it("staging dir replaced by a symlink to an outside dir after validation: zero writes outside, no artifact, no record, no message", async () => {
    const store = new ThreePaceStore(path.join(tmp, "d4"));
    seedStore(store, "<h1>T</h1>");
    const outside = path.join(tmp, "outside-staging3");
    fs.mkdirSync(outside);
    const att = path.join(store.dataDir, "attachments");
    fs.mkdirSync(att, { recursive: true });
    const staging = path.join(store.dataDir, ".export-staging");
    let swapped = 0;
    setPublishRaceHookForTests(() => {
      swapped++;
      fs.renameSync(staging, `${staging}.moved`);
      fs.symlinkSync(outside, staging, "dir");
    }, "after_staging_validate");
    const res = await renderPdfTemplateAndSend(store, {
      docId: "doc_f", botId: "bot_reader", threadId: "th_dm_bot_reader",
      renderOptions: { chromePath: "/bin/chrome", exec: async (_b: string, args: string[]) => fs.writeFileSync(pdfArg(args), "%PDF-1.7\n%%EOF\n") },
    });
    expect(swapped).toBe(1);
    expect(res.ok).toBe(false);
    expect(res.code).toBe("PUBLISH_REFUSED");
    expect(fs.readdirSync(outside)).toEqual([]);
    expect(fs.readdirSync(att).filter((f) => !f.startsWith("."))).toEqual([]);
    expect(registryEntries(store.dataDir)).toEqual({});
    expect(store.getSnapshot().messagesByThread.th_dm_bot_reader ?? []).toHaveLength(0);
    store.close();
  });

  it("staging swap during a direct render: refused, zero writes outside", async () => {
    const root = path.join(tmp, "root2");
    const att = path.join(root, "attachments");
    const outside = path.join(tmp, "outside-staging4");
    fs.mkdirSync(att, { recursive: true });
    fs.mkdirSync(outside);
    const staging = path.join(root, ".export-staging");
    setPublishRaceHookForTests(() => {
      fs.renameSync(staging, `${staging}.moved`);
      fs.symlinkSync(outside, staging, "dir");
    }, "after_staging_validate");
    const ok = await renderHtmlToPdfFile("<p>x</p>", path.join(att, "x.pdf"), {
      chromePath: "/bin/chrome",
      exec: async (_b, args) => fs.writeFileSync(pdfArg(args), "%PDF-1.7\n%%EOF\n"),
      trustedRoot: root,
      onDiagnostic: () => {},
    });
    expect(ok).toBe(false);
    expect(fs.readdirSync(outside)).toEqual([]);
    expect(fs.readdirSync(att)).toEqual([]);
  });
});
