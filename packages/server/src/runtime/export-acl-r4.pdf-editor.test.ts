import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Bot } from "@3pace/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { startThreePaceServer } from "../index.ts";
import { issueMcpSessionToken, MCP_SESSION_HEADER } from "./mcp-session.ts";
import { recordAttachmentSource, recordExportArtifact } from "./pdf-export-access.ts";

/**
 * Astra round 4 · Track 7 #1 — the verified bot's read policy lives in the SHARED export authorization, so the
 * HTTP export (`/api/docs/:id/export-pdf`) and artifact downloads (GET / HEAD, both routes) refuse a bot whose
 * call policy forbids reading — before any attachment is opened and before any artifact is produced or served.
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

let dataDir: string;
let srv: Awaited<ReturnType<typeof startThreePaceServer>>;
let attDir: string;
beforeEach(async () => {
  process.env.THREE_PACE_TEST_MODE = "1";
  process.env.THREE_PACE_DEMO_SEED = "0";
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "tp-export-acl4-"));
  srv = await startThreePaceServer({ port: 0, host: "127.0.0.1", dataDir });
  attDir = path.join(dataDir, "attachments");
  fs.mkdirSync(attDir, { recursive: true });
  fs.writeFileSync(path.join(attDir, "att_logo-l.png"), PNG);
  fs.writeFileSync(path.join(attDir, "att_out-成品.pdf"), "%PDF-1.4 SECRET-ARTIFACT");
  srv.store.mutate("seed", (snap) => {
    for (const [id, read] of [["bot_noread", false], ["bot_reader", true]] as const) {
      snap.bots.push({ id, name: id, ownerId: snap.me.id, dmThreadId: `th_dm_${id}`, callPolicy: policy(read), skillIds: [], createdAt: 1 } as unknown as Bot);
      snap.threads.push({ id: `th_dm_${id}`, kind: "bot_dm", targetId: id, title: id, pinned: false, hidden: false, unreadCount: 0, lastMessagePreview: "", lastMessageAt: 0 } as never);
      snap.messagesByThread[`th_dm_${id}`] = [];
    }
    snap.docs.unshift({
      id: "doc_t4", kind: "pdf_template", title: "报价", ownerId: snap.me.id, visibility: "private", grants: [], createdAt: 1, updatedAt: 1,
      content: JSON.stringify({ mode: "custom_html", customHtml: `<h1>T</h1><img src="/api/attachments/att_logo/l.png">` }),
    } as never);
  });
  recordAttachmentSource(dataDir, "att_logo-l.png", { docId: "doc_t4" });
  recordExportArtifact(dataDir, "att_out-成品.pdf", { docId: "doc_t4" });
});
afterEach(async () => {
  vi.restoreAllMocks();
  await srv.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
});
const session = (botId: string) => ({ [MCP_SESSION_HEADER]: issueMcpSessionToken(botId, `th_dm_${botId}`) });
const opensOf = (spy: { mock: { calls: ArrayLike<unknown>[] } }, needle: string) => spy.mock.calls.filter((c) => String(c[0]).includes(needle)).length;

describe("HTTP export · bot read policy in the shared authorization", () => {
  it("a bot that may not read: approval card, attachment never opened, no artifact produced or recorded", async () => {
    const before = fs.readdirSync(attDir).sort();
    const opens = vi.spyOn(fs, "openSync");
    const reads = vi.spyOn(fs, "readFileSync");
    const res = await fetch(`${srv.baseUrl}/api/docs/doc_t4/export-pdf`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...session("bot_noread") },
      body: JSON.stringify({ html: `<h1>T</h1><img src="/api/attachments/att_logo/l.png">` }),
    });
    const out = (await res.json()) as { ok: boolean; actionCard?: unknown; code?: string };
    expect(out.ok).toBe(false);
    expect(out.actionCard ?? out.code).toBeTruthy();
    expect(opensOf(opens, "att_logo-l.png") + opensOf(reads, "att_logo-l.png")).toBe(0);
    expect(fs.readdirSync(attDir).sort()).toEqual(before);
    expect(Object.keys(registryEntries(dataDir))).toEqual(["att_out-成品.pdf"]);
  });
});

describe("artifact download · bot read policy (GET and HEAD, both routes)", () => {
  const urls = [`/api/attachments/att_out/${encodeURIComponent("成品.pdf")}`, `/api/attachments/${encodeURIComponent("att_out-成品.pdf")}`];

  it("a bot that may not read gets 403 and no bytes; a reading bot still downloads", async () => {
    for (const u of urls) {
      for (const method of ["GET", "HEAD"]) {
        const res = await fetch(`${srv.baseUrl}${u}`, { method, headers: session("bot_noread") });
        expect(res.status, `${method} ${u}`).toBe(403);
        if (method === "GET") expect(await res.text()).not.toContain("SECRET-ARTIFACT");
        else expect(res.headers.get("content-type") ?? "").not.toContain("pdf");
      }
      const ok = await fetch(`${srv.baseUrl}${u}`, { headers: session("bot_reader") });
      expect(ok.status).toBe(200);
      expect(await ok.text()).toContain("SECRET-ARTIFACT");
    }
  });
});
