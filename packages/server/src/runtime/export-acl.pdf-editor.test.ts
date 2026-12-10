import fs from "node:fs";
import type { IncomingMessage } from "node:http";
import os from "node:os";
import path from "node:path";
import type { Bot, DocItem } from "@3pace/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ThreePaceStore } from "../db.ts";
import { startThreePaceServer } from "../index.ts";
import { recordExportArtifact } from "./pdf-export-access.ts";
import { inlineAttachmentImages, renderPdfTemplateAndSend } from "./pdf-template-render.ts";

/**
 * Astra closing · Track 7 #1 — one ACL for every export path.
 *  - render_pdf_template (bot): bot read policy + doc access + project export policy + the receiving thread's
 *    members, all BEFORE the template is parsed, any attachment is opened or any artifact is written;
 *  - attachment images are inlined only when the render's principal may read them (checked before opening);
 *  - exported artifacts remember their source and both download routes (GET / HEAD) re-authorize against it.
 */
const PNG = Buffer.from(
  "89504e470d0a1a0a0000000d4948445200000001000000010806000000" + "1f15c4890000000d4944415478da63f8ffff3f0005fe02fea7d6a4c80000000049454e44ae426082",
  "hex",
);

/** recorded export artifacts (the record is written before publish and rolled back when nothing was published) */
const registryEntries = (dataDir: string): Record<string, unknown> => {
  const f = path.join(dataDir, "export-artifacts.json");
  return fs.existsSync(f) ? (JSON.parse(fs.readFileSync(f, "utf8")) as Record<string, unknown>) : {};
};

let tmp: string;
beforeEach(() => {
  process.env.THREE_PACE_TEST_MODE = "1";
  process.env.THREE_PACE_DEMO_SEED = "0";
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "tp-export-acl-"));
});
afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(tmp, { recursive: true, force: true });
});

function opensOf(spy: { mock: { calls: ArrayLike<unknown>[] } }, needle: string) {
  return spy.mock.calls.filter((c) => String(c[0]).includes(needle)).length;
}

describe("inlineAttachmentImages · principal check before any read", () => {
  it("denied attachments are dropped without being opened; allowed ones are inlined", () => {
    const dir = path.join(tmp, "attachments");
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, "att_ok-a.png"), PNG);
    fs.writeFileSync(path.join(dir, "att_no-b.png"), PNG);
    const spy = vi.spyOn(fs, "openSync");
    const html = inlineAttachmentImages(
      `<img src="/api/attachments/att_ok/a.png"><img src="/api/attachments/att_no/b.png">`,
      dir,
      (attId) => attId === "att_ok",
    );
    expect(html).toContain("data:image/png;base64,");
    expect(html).not.toContain("att_no");
    expect(opensOf(spy, "att_no-b.png")).toBe(0);
    expect(opensOf(spy, "att_ok-a.png")).toBe(1);
  });
});

describe("render_pdf_template · bot / thread / project ACL before any read or write", () => {
  const POLICY = { allowedCallers: ["*"], allowChatAndRead: true, allowDocAndSheetWrite: true, allowShellExecution: false, allowMiniAppWrite: false, allowBrowserControl: false, exposeOwnerPrivateMemoryInGroups: false };
  function setup(opts: { botPolicy?: Partial<typeof POLICY>; group?: boolean; tplHtml?: string } = {}) {
    const store = new ThreePaceStore(path.join(tmp, "data"));
    const attDir = path.join(store.dataDir, "attachments");
    fs.mkdirSync(attDir, { recursive: true });
    fs.writeFileSync(path.join(attDir, "att_tpl-logo.png"), PNG);
    fs.writeFileSync(path.join(attDir, "att_foreign-secret.png"), PNG);
    const ids = store.mutate("seed", (snap) => {
      const bot = { id: "bot_r", name: "渲染 Bot", ownerId: snap.me.id, dmThreadId: "th_dm_r", callPolicy: { ...POLICY, ...opts.botPolicy }, skillIds: [], createdAt: 1 } as unknown as Bot;
      snap.bots.push(bot);
      snap.threads.push({ id: "th_dm_r", kind: "bot_dm", targetId: bot.id, title: "r", pinned: false, hidden: false, unreadCount: 0, lastMessagePreview: "", lastMessageAt: 0 } as never);
      snap.messagesByThread.th_dm_r = [];
      if (opts.group) {
        snap.groups.push({ id: "grp_x", name: "外部群", memberFriendIds: ["fr_out"], memberBotIds: [bot.id] } as never);
        snap.threads.push({ id: "th_grp_x", kind: "group", targetId: "grp_x", title: "g", pinned: false, hidden: false, unreadCount: 0, lastMessagePreview: "", lastMessageAt: 0 } as never);
        snap.messagesByThread.th_grp_x = [];
      }
      const doc = {
        id: "doc_tpl_acl", kind: "pdf_template", title: "保密报价", ownerId: snap.me.id, grants: [], visibility: "private", createdAt: 1, updatedAt: 1,
        content: JSON.stringify({ mode: "custom_html", customHtml: opts.tplHtml ?? `<h1>SECRET</h1><img src="/api/attachments/att_tpl/logo.png">` }),
      };
      snap.docs.unshift(doc as never);
      return { botId: bot.id, docId: doc.id };
    });
    return { store, attDir, ...ids };
  }
  const outputs = (attDir: string) => fs.readdirSync(attDir).filter((f) => !f.startsWith("att_tpl-") && !f.startsWith("att_foreign-"));

  it("bot without read permission: denied with an approval card, nothing opened, nothing written", async () => {
    const { store, attDir, botId, docId } = setup({ botPolicy: { allowChatAndRead: false } });
    const spy = vi.spyOn(fs, "openSync");
    const res = await renderPdfTemplateAndSend(store, { docId, botId, threadId: "th_dm_r", renderOptions: { chromePath: null } });
    expect(res.ok).toBe(false);
    expect(res.code).toBe("FORBIDDEN_NEEDS_APPROVAL");
    expect(opensOf(spy, "att_")).toBe(0);
    expect(outputs(attDir)).toEqual([]);
    store.close();
  });

  it("posting into a group whose members cannot read the doc is denied; nothing opened or written", async () => {
    const { store, attDir, botId, docId } = setup({ group: true });
    const spy = vi.spyOn(fs, "openSync");
    const res = await renderPdfTemplateAndSend(store, { docId, botId, threadId: "th_grp_x", renderOptions: { chromePath: null } });
    expect(res.ok).toBe(false);
    expect(opensOf(spy, "att_")).toBe(0);
    expect(outputs(attDir)).toEqual([]);
    store.close();
  });

  it("missing / unknown bot identity fails closed", async () => {
    const { store, attDir, docId } = setup();
    const res = await renderPdfTemplateAndSend(store, { docId, threadId: "th_dm_r", renderOptions: { chromePath: null } });
    expect(res.ok).toBe(false);
    expect(outputs(attDir)).toEqual([]);
    store.close();
  });

  it("an override pointing at a foreign attachment refuses the whole render (nothing opened, nothing published)", async () => {
    const { store, attDir, botId, docId } = setup();
    const spy = vi.spyOn(fs, "openSync");
    const res = await renderPdfTemplateAndSend(store, {
      docId,
      botId,
      threadId: "th_dm_r",
      customHtml: `<h1>x</h1><img src="/api/attachments/att_tpl/logo.png"><img src="/api/attachments/att_foreign/secret.png">`,
      renderOptions: { chromePath: null },
    });
    expect(res.ok).toBe(false);
    expect(res.code).toBe("ATTACHMENT_IMAGE_DENIED");
    expect(opensOf(spy, "att_foreign-secret.png")).toBe(0);
    expect(opensOf(spy, "att_tpl-logo.png")).toBe(0);
    expect(outputs(attDir)).toHaveLength(0);
    store.close();
  });

  it("allowed render: template's own attachment is inlined; artifact source is recorded", async () => {
    const { store, attDir, botId, docId } = setup();
    const spy = vi.spyOn(fs, "openSync");
    const res = await renderPdfTemplateAndSend(store, {
      docId,
      botId,
      threadId: "th_dm_r",
      customHtml: `<h1>x</h1><img src="/api/attachments/att_tpl/logo.png">`,
      renderOptions: { chromePath: null },
    });
    expect(res.ok).toBe(true);
    expect(opensOf(spy, "att_tpl-logo.png")).toBe(1);
    const reg = JSON.parse(fs.readFileSync(path.join(store.dataDir, "export-artifacts.json"), "utf8")) as Record<string, { docId: string }>;
    expect(Object.values(reg).some((v) => v.docId === docId)).toBe(true);
    expect(outputs(attDir)).toHaveLength(1);
    store.close();
  });
});

describe("Track 7 #2 · bot HTML fallback shares the PDF's exclusive, bounded publish", () => {
  const POLICY = { allowedCallers: ["*"], allowChatAndRead: true, allowDocAndSheetWrite: true, allowShellExecution: false, allowMiniAppWrite: false, allowBrowserControl: false, exposeOwnerPrivateMemoryInGroups: false };
  function setup() {
    const store = new ThreePaceStore(path.join(tmp, "data"));
    const ids = store.mutate("seed", (snap) => {
      const bot = { id: "bot_f", name: "f", ownerId: snap.me.id, dmThreadId: "th_dm_f", callPolicy: POLICY, skillIds: [], createdAt: 1 } as unknown as Bot;
      snap.bots.push(bot);
      snap.threads.push({ id: "th_dm_f", kind: "bot_dm", targetId: bot.id, title: "f", pinned: false, hidden: false, unreadCount: 0, lastMessagePreview: "", lastMessageAt: 0 } as never);
      snap.messagesByThread.th_dm_f = [];
      const doc = { id: "doc_tpl_f", kind: "pdf_template", title: "t", ownerId: snap.me.id, grants: [], visibility: "private", createdAt: 1, updatedAt: 1, content: JSON.stringify({ mode: "custom_html", customHtml: `<h1>F</h1><img src="/api/attachments/att_tpl/logo.png">` }) };
      snap.docs.unshift(doc as never);
      return { botId: bot.id, docId: doc.id };
    });
    const attDir = path.join(store.dataDir, "attachments");
    const outside = path.join(tmp, "outside");
    fs.mkdirSync(outside);
    fs.writeFileSync(path.join(outside, "att_tpl-logo.png"), PNG);
    return { store, attDir, outside, ...ids };
  }
  const listAll = (dir: string) => (fs.existsSync(dir) ? fs.readdirSync(dir) : []);

  it("symlinked attachments dir, no Chrome (HTML fallback path): refused before any read; nothing written inside or outside", async () => {
    const { store, attDir, outside, botId, docId } = setup();
    fs.rmSync(attDir, { recursive: true, force: true });
    fs.symlinkSync(outside, attDir, "dir");
    const spy = vi.spyOn(fs, "openSync");
    const res = await renderPdfTemplateAndSend(store, { docId, botId, threadId: "th_dm_f", renderOptions: { chromePath: null } });
    expect(res.ok).toBe(false);
    expect(res.code).toBe("PUBLISH_REFUSED");
    expect(opensOf(spy, "att_tpl-logo.png")).toBe(0);
    expect(listAll(outside)).toEqual(["att_tpl-logo.png"]);
    expect(registryEntries(store.dataDir)).toEqual({});
    expect((store.getSnapshot().messagesByThread.th_dm_f ?? []).length).toBe(0);
    store.close();
  });

  it("symlinked attachments dir with Chrome available: refused, Chrome never spawned, no HTML fallback", async () => {
    const { store, attDir, outside, botId, docId } = setup();
    fs.rmSync(attDir, { recursive: true, force: true });
    fs.symlinkSync(outside, attDir, "dir");
    const exec = vi.fn(async () => undefined);
    const res = await renderPdfTemplateAndSend(store, { docId, botId, threadId: "th_dm_f", renderOptions: { chromePath: "/fake/chrome", exec } });
    expect(res.code).toBe("PUBLISH_REFUSED");
    expect(exec).not.toHaveBeenCalled();
    expect(listAll(outside)).toEqual(["att_tpl-logo.png"]);
    store.close();
  });

  it("directory swapped for a symlink while Chrome runs: the PDF publish is refused and the bot does NOT fall back to HTML", async () => {
    const { store, attDir, outside, botId, docId } = setup();
    const exec = vi.fn(async (_bin: string, args: string[]) => {
      const out = args.find((a) => a.startsWith("--print-to-pdf="))!.slice("--print-to-pdf=".length);
      fs.writeFileSync(out, Buffer.from("%PDF-1.4\n%%EOF\n"));
      fs.rmSync(attDir, { recursive: true, force: true });
      fs.symlinkSync(outside, attDir, "dir");
    });
    const res = await renderPdfTemplateAndSend(store, { docId, botId, threadId: "th_dm_f", renderOptions: { chromePath: "/fake/chrome", exec: exec as never } });
    expect(exec).toHaveBeenCalledTimes(1);
    expect(res.ok).toBe(false);
    expect(res.code).toBe("PUBLISH_REFUSED");
    expect(listAll(outside)).toEqual(["att_tpl-logo.png"]);
    expect(registryEntries(store.dataDir)).toEqual({});
    store.close();
  });

  it("happy fallback (no Chrome) still publishes exactly one HTML artifact inside the real attachments dir", async () => {
    const { store, attDir, botId, docId } = setup();
    const res = await renderPdfTemplateAndSend(store, { docId, botId, threadId: "th_dm_f", renderOptions: { chromePath: null } });
    expect(res.ok).toBe(true);
    const files = listAll(attDir);
    expect(files.filter((f) => f.endsWith(".html"))).toHaveLength(1);
    expect(files.some((f) => f.includes(".partial"))).toBe(false);
    store.close();
  });
});

describe("artifact downloads · both routes, GET and HEAD, re-authorized against the source", () => {
  let dataDir: string;
  let srv: Awaited<ReturnType<typeof startThreePaceServer>>;
  beforeEach(async () => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "tp-export-dl-"));
    srv = await startThreePaceServer({ port: 0, host: "127.0.0.1", dataDir });
    srv.server.prependListener("request", (req: IncomingMessage) => {
      const ip = req.headers["x-test-lan-ip"];
      // per request: a keep-alive socket reused after a simulated LAN call must be loopback again
      Object.defineProperty(req.socket, "remoteAddress", { value: typeof ip === "string" ? ip : "127.0.0.1", configurable: true });
    });
  });
  afterEach(async () => {
    await srv.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  function artifact(docExtra: Partial<DocItem>, projectLocked = false) {
    srv.store.mutate("t", (snap) => {
      if (projectLocked) {
        snap.projects.push({ id: "proj_l", name: "锁定", contentPolicy: { allowMemberDocEdit: true, allowMemberSheetWrite: true, allowMemberMiniAppWrite: true, allowMemberExport: false, allowExternalShare: false }, createdAt: 1, updatedAt: 1 } as never);
      }
      snap.docs.unshift({ id: "doc_src", kind: "pdf_template", title: "来源", ownerId: snap.me.id, content: "{}", grants: [], visibility: "private", createdAt: 1, updatedAt: 1, ...docExtra } as never);
    });
    const attDir = path.join(dataDir, "attachments");
    fs.mkdirSync(attDir, { recursive: true });
    fs.writeFileSync(path.join(attDir, "att_out-成品.pdf"), "%PDF-1.4 SECRET-ARTIFACT");
    fs.writeFileSync(path.join(attDir, "att_chat-photo.png"), PNG);
    recordExportArtifact(dataDir, "att_out-成品.pdf", { docId: "doc_src" });
  }
  const urls = () => [`/api/attachments/att_out/${encodeURIComponent("成品.pdf")}`, `/api/attachments/${encodeURIComponent("att_out-成品.pdf")}`];

  it("unpaired LAN callers get 401 on GET and HEAD for both routes; ordinary attachments are unaffected for trusted callers", async () => {
    artifact({});
    for (const u of urls()) {
      for (const method of ["GET", "HEAD"]) {
        const res = await fetch(`${srv.baseUrl}${u}`, { method, headers: { "x-test-lan-ip": "192.168.1.60" } });
        expect(res.status, `${method} ${u}`).toBe(401);
        if (method === "GET") expect(await res.text()).not.toContain("SECRET-ARTIFACT");
      }
    }
    const ok = await fetch(`${srv.baseUrl}/api/attachments/att_chat/photo.png`);
    expect(ok.status).toBe(200);
  });

  it("source in a project that forbids member export, caller not the owner → 403 on GET and HEAD, both routes", async () => {
    artifact({ projectId: "proj_l", ownerId: "u_friend", ownerNodeId: "node_friend", isRemoteShared: true, visibility: "shared" } as never, true);
    for (const u of urls()) {
      for (const method of ["GET", "HEAD"]) {
        const res = await fetch(`${srv.baseUrl}${u}`, { method });
        expect(res.status, `${method} ${u}`).toBe(403);
        if (method === "GET") expect(await res.text()).not.toContain("SECRET-ARTIFACT");
      }
    }
  });

  it("the owner can download their own artifact through both routes", async () => {
    artifact({});
    for (const u of urls()) {
      const res = await fetch(`${srv.baseUrl}${u}`);
      expect(res.status).toBe(200);
      expect(await res.text()).toContain("SECRET-ARTIFACT");
    }
  });
});
