import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Bot } from "@3pace/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ThreePaceStore } from "../db.ts";
import { startThreePaceServer } from "../index.ts";
import { issueMcpSessionToken, MCP_SESSION_HEADER } from "./mcp-session.ts";
import { recordAttachmentSource, recordExportArtifact } from "./pdf-export-access.ts";
import { renderPdfTemplateAndSend } from "./pdf-template-render.ts";

/**
 * Astra round 3 · Track 7 #1 — export ACL gaps:
 *  - render_pdf_template over HTTP requires a verified MCP session (no body botId), and the session-bound thread
 *    cannot be overridden by `args.threadId`;
 *  - an attachment is inlined by ITS OWN provenance + current permission, never because a template body names it;
 *  - artifact publish and its source record commit together; a missing / corrupt record never downgrades an
 *    artifact to an ordinary attachment.
 */
const PNG = Buffer.from(
  "89504e470d0a1a0a0000000d4948445200000001000000010806000000" + "1f15c4890000000d4944415478da63f8ffff3f0005fe02fea7d6a4c80000000049454e44ae426082",
  "hex",
);
const POLICY = { allowedCallers: ["*"], allowChatAndRead: true, allowDocAndSheetWrite: true, allowShellExecution: false, allowMiniAppWrite: false, allowBrowserControl: false, exposeOwnerPrivateMemoryInGroups: false };

let tmp: string;
beforeEach(() => {
  process.env.THREE_PACE_TEST_MODE = "1";
  process.env.THREE_PACE_DEMO_SEED = "0";
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "tp-export-acl3-"));
});
afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(tmp, { recursive: true, force: true });
});
const opensOf = (spy: { mock: { calls: ArrayLike<unknown>[] } }, needle: string) => spy.mock.calls.filter((c) => String(c[0]).includes(needle)).length;

function seed(store: ThreePaceStore, opts: { sharedWrite?: boolean; tplHtml?: string } = {}) {
  const attDir = path.join(store.dataDir, "attachments");
  fs.mkdirSync(attDir, { recursive: true });
  fs.writeFileSync(path.join(attDir, "att_secret-s.png"), PNG);
  fs.writeFileSync(path.join(attDir, "att_logo-l.png"), PNG);
  store.mutate("seed", (snap) => {
    for (const id of ["bot_a", "bot_b"]) {
      snap.bots.push({ id, name: id, ownerId: snap.me.id, dmThreadId: `th_dm_${id}`, callPolicy: POLICY, skillIds: [], createdAt: 1 } as unknown as Bot);
      snap.threads.push({ id: `th_dm_${id}`, kind: "bot_dm", targetId: id, title: id, pinned: false, hidden: false, unreadCount: 0, lastMessagePreview: "", lastMessageAt: 0 } as never);
      snap.messagesByThread[`th_dm_${id}`] = [];
    }
    snap.docs.unshift({
      id: "doc_t3", kind: "pdf_template", title: "报价", ownerId: snap.me.id, visibility: opts.sharedWrite ? "shared" : "private",
      grants: opts.sharedWrite ? [{ targetKind: "friend", targetId: "fr_collab", access: "write" }] : [], createdAt: 1, updatedAt: 1,
      content: JSON.stringify({ mode: "custom_html", customHtml: opts.tplHtml ?? "<h1>T</h1>" }),
    } as never);
  });
  return attDir;
}
const outputs = (attDir: string) => fs.readdirSync(attDir).filter((f) => !/^att_(secret|logo)-/.test(f));

describe("render_pdf_template over HTTP · session-bound identity", () => {
  let dataDir: string;
  let srv: Awaited<ReturnType<typeof startThreePaceServer>>;
  beforeEach(async () => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "tp-export-acl3-srv-"));
    srv = await startThreePaceServer({ port: 0, host: "127.0.0.1", dataDir });
  });
  afterEach(async () => {
    await srv.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  const invoke = (body: Record<string, unknown>, headers: Record<string, string> = {}) =>
    fetch(`${srv.baseUrl}/api/tools/invoke`, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });

  it("no MCP session: refused (body botId is not an identity); nothing read or written", async () => {
    const attDir = seed(srv.store);
    const spy = vi.spyOn(fs, "openSync");
    const res = await invoke({ tool: "render_pdf_template", botId: "bot_a", args: { docId: "doc_t3" } });
    expect(res.status).toBe(401);
    expect(((await res.json()) as { code: string }).code).toBe("MCP_SESSION_REQUIRED");
    expect(opensOf(spy, "att_")).toBe(0);
    expect(outputs(attDir)).toEqual([]);
  });

  it("session bound to bot_a's DM: args.threadId pointing elsewhere is refused; nothing written or posted", async () => {
    const attDir = seed(srv.store);
    const res = await invoke(
      { tool: "render_pdf_template", args: { docId: "doc_t3", threadId: "th_dm_bot_b" } },
      { [MCP_SESSION_HEADER]: issueMcpSessionToken("bot_a", "th_dm_bot_a") },
    );
    const out = (await res.json()) as { ok: boolean; code?: string };
    expect(out.ok).toBe(false);
    expect(out.code).toBe("CALLER_IDENTITY_MISMATCH");
    expect(outputs(attDir)).toEqual([]);
    expect(srv.store.getSnapshotReadOnly().messagesByThread.th_dm_bot_b ?? []).toHaveLength(0);
  });
});

describe("attachment inlining · provenance, not template references", () => {
  it("a collaborator writes a foreign attachment url into a shared template: never opened; the whole render is refused (final round)", async () => {
    const store = new ThreePaceStore(path.join(tmp, "d1"));
    seed(store, { sharedWrite: true, tplHtml: `<h1>T</h1><img src="/api/attachments/att_secret/s.png">` });
    const spy = vi.spyOn(fs, "openSync");
    const res = await renderPdfTemplateAndSend(store, { docId: "doc_t3", botId: "bot_a", threadId: "th_dm_bot_a", renderOptions: { chromePath: null } });
    expect(res.ok).toBe(false);
    expect(res.code).toBe("ATTACHMENT_IMAGE_DENIED");
    expect(opensOf(spy, "att_secret-s.png")).toBe(0);
    store.close();
  });

  it("an image uploaded FOR the template (recorded provenance) is inlined", async () => {
    const store = new ThreePaceStore(path.join(tmp, "d2"));
    seed(store, { sharedWrite: true, tplHtml: `<h1>T</h1><img src="/api/attachments/att_logo/l.png">` });
    recordAttachmentSource(store.dataDir, "att_logo-l.png", { docId: "doc_t3" });
    const spy = vi.spyOn(fs, "openSync");
    const res = await renderPdfTemplateAndSend(store, { docId: "doc_t3", botId: "bot_a", threadId: "th_dm_bot_a", renderOptions: { chromePath: null } });
    expect(res.ok).toBe(true);
    expect(opensOf(spy, "att_logo-l.png")).toBe(1);
    store.close();
  });

  it("owner-only template keeps inlining the owner's legacy (unregistered) uploads", async () => {
    const store = new ThreePaceStore(path.join(tmp, "d3"));
    seed(store, { tplHtml: `<h1>T</h1><img src="/api/attachments/att_logo/l.png">` });
    const spy = vi.spyOn(fs, "openSync");
    await renderPdfTemplateAndSend(store, { docId: "doc_t3", botId: "bot_a", threadId: "th_dm_bot_a", renderOptions: { chromePath: null } });
    expect(opensOf(spy, "att_logo-l.png")).toBe(1);
    store.close();
  });
});

describe("artifact publish ⇄ source record", () => {
  it("the source record cannot be written: no artifact is published and nothing is posted", async () => {
    const store = new ThreePaceStore(path.join(tmp, "d4"));
    const attDir = seed(store);
    fs.mkdirSync(path.join(store.dataDir, "export-artifacts.json")); // makes the registry write fail
    const res = await renderPdfTemplateAndSend(store, { docId: "doc_t3", botId: "bot_a", threadId: "th_dm_bot_a", renderOptions: { chromePath: null } });
    expect(res.ok).toBe(false);
    expect(outputs(attDir)).toEqual([]);
    expect(store.getSnapshot().messagesByThread.th_dm_bot_a ?? []).toHaveLength(0);
    store.close();
  });

  it("a corrupt registry fails closed: bots are refused the download, the local owner still gets it", async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "tp-export-acl3-dl-"));
    const srv = await startThreePaceServer({ port: 0, host: "127.0.0.1", dataDir });
    try {
      const attDir = seed(srv.store);
      fs.writeFileSync(path.join(attDir, "att_out-成品.pdf"), "%PDF-1.4 SECRET-ARTIFACT");
      recordExportArtifact(dataDir, "att_out-成品.pdf", { docId: "doc_t3" });
      fs.writeFileSync(path.join(dataDir, "export-artifacts.json"), "{ not json");
      const url = `${srv.baseUrl}/api/attachments/att_out/${encodeURIComponent("成品.pdf")}`;
      const asBot = await fetch(url, { headers: { [MCP_SESSION_HEADER]: issueMcpSessionToken("bot_a", "th_dm_bot_a") } });
      expect(asBot.status).toBe(403);
      expect(await asBot.text()).not.toContain("SECRET-ARTIFACT");
      const asOwner = await fetch(url);
      expect(asOwner.status).toBe(200);
    } finally {
      await srv.close();
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });
});
