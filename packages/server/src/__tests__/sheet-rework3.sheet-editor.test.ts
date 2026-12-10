import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import type { Bot, DocItem, SheetTab } from "@3pace/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { handleAssetAndStudioMutations } from "../crud-studio.ts";
import { ThreePaceStore } from "../db.ts";
import { createRequestHandler } from "../routes.ts";
import { MCP_SESSION_HEADER, issueMcpSessionToken } from "../runtime/mcp-session.ts";
import { RemoteAccessManager } from "../runtime/remote-access.ts";
import { invokeRegisteredTool } from "../tool-registry.ts";
import { setXlsxImportWorkerResolverForTests } from "../runtime/sheet/xlsx-exceljs.ts";
import ExcelJS from "exceljs";

/**
 * Astra REJECT round 3 · server:
 *  #2 /api/tools/invoke derives the tool caller from the authenticated request for every origin (loopback, paired
 *     device, signed bot session): a body `callerUserId` never changes an authorization outcome of read_doc /
 *     sheet_apply_ops (no escalation to a friend's grant, no narrowing either);
 *  #3 the column / region ghost-diff batch decision enforces the project `sheet_write` content policy (approval card,
 *     never a silent 403) before anything changes; the whole batch stays untouched when the project forbids writes.
 */
const BOT = "bot_sheet_r3";
const SECRET = "机密-毛利-73%";
const LAN = { "x-test-remote-ip": "192.168.1.31" };
let dir: string;
let store: ThreePaceStore;
let server: http.Server;
let baseUrl: string;
let remote: RemoteAccessManager;

const tab = (id: string, title: string, grid: string[][]): SheetTab => ({ id, title, frozenRows: 1, frozenCols: 0, colWidths: {}, rows: grid.map((r) => r.map((raw) => ({ raw }))) });

beforeEach(async () => {
  process.env.THREE_PACE_TEST_MODE = "1";
  process.env.THREE_PACE_DEMO_SEED = "0";
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "tp-sheet-r3-"));
  store = new ThreePaceStore(dir);
  store.mutate("seed_bot", (snap) => {
    snap.bots.push({
      id: BOT, name: "表格 Bot", ownerId: snap.me.id, dmThreadId: `th_dm_${BOT}`, busy: false, skillIds: [], createdAt: Date.now(),
      callPolicy: { allowedCallers: ["*"], allowChatAndRead: true, allowDocAndSheetWrite: true, allowShellExecution: false, allowMiniAppWrite: false, allowBrowserControl: false, exposeOwnerPrivateMemoryInGroups: false },
    } as unknown as Bot);
  });
  let port = 0;
  remote = new RemoteAccessManager(dir, () => port, { autoStart: false });
  const handler = createRequestHandler(store, () => port, undefined, remote);
  server = http.createServer((req, res) => {
    const spoof = req.headers["x-test-remote-ip"];
    if (typeof spoof === "string") Object.defineProperty(req.socket, "remoteAddress", { value: spoof, configurable: true });
    void handler(req, res);
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  const addr = server.address();
  port = typeof addr === "object" && addr ? addr.port : 0;
  baseUrl = `http://127.0.0.1:${port}`;
});
afterEach(async () => {
  await new Promise<void>((r) => server.close(() => r()));
  store.close();
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

const headOf = (id: string) => store.vault?.getHead(id)?.versionId ?? null;
const docOf = (id: string) => store.getSnapshot().docs.find((d) => d.id === id)!;
const cell = (id: string, r: number, c: number) => docOf(id).sheets?.[0]?.rows[r]?.[c]?.raw ?? "";
const post = async (p: string, body: unknown, headers: Record<string, string> = {}) => {
  const res = await fetch(`${baseUrl}${p}`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
  return { status: res.status, json: (await res.json()) as Record<string, unknown> };
};
const paired = () => ({ authorization: `Bearer ${remote.getConfig().pairToken}`, ...LAN });
const session = () => ({ [MCP_SESSION_HEADER]: issueMcpSessionToken(BOT, null) });
const setC1 = (docId: string, value: string) => ({ docId, baseVersionId: headOf(docId), ops: [{ op: "set_cells", sheet: { id: "sh_a" }, range: "C1", values: [[value]] }] });

/** a friend's sheet synced to this node: the friend (and u_friend only) may read + write it — not the local owner */
function friendsSheet(): DocItem {
  const doc = handleAssetAndStudioMutations(store).createDoc({ title: "好友的表", kind: "sheet", sheets: [tab("sh_a", "数据", [["项目", "值"], ["毛利", SECRET]])] }).doc;
  store.mutate("foreign", (snap) => {
    const d = snap.docs.find((x) => x.id === doc.id)!;
    d.ownerId = "u_friend";
    d.ownerName = "Friend";
    d.ownerNodeId = "node_friend_0000";
    d.isRemoteShared = true;
    d.visibility = "private";
    d.grants = [{ targetKind: "friend", targetId: "u_friend", access: "write" } as never];
  });
  return docOf(doc.id);
}
function mySheet(): DocItem {
  return handleAssetAndStudioMutations(store).createDoc({ title: "我的表", kind: "sheet", sheets: [tab("sh_a", "数据", [["项目", "值"], ["毛利", SECRET]])] }).doc;
}

const ORIGINS: Array<[string, () => Record<string, string>]> = [
  ["loopback", () => ({})],
  ["paired device", paired],
  ["signed bot session", session],
];

describe("#2 the tool caller is derived from the request, never from the body", () => {
  for (const [name, headers] of ORIGINS) {
    it(`${name}: read_doc on the friend's sheet answers exactly as for the request identity, whatever the body claims`, async () => {
      const doc = friendsSheet();
      const plain = await post("/api/tools/invoke", { tool: "read_doc", botId: BOT, args: { docId: doc.id } }, headers());
      for (const claim of ["u_friend", "u_stranger"]) {
        const forged = await post("/api/tools/invoke", { tool: "read_doc", botId: BOT, callerUserId: claim, args: { docId: doc.id } }, headers());
        expect(forged.json.ok, claim).toBe(plain.json.ok);
        expect(forged.json.code, claim).toBe(plain.json.code);
        expect(JSON.stringify(forged.json).includes(SECRET), claim).toBe(JSON.stringify(plain.json).includes(SECRET));
      }
    });

    it(`${name}: claiming the friend's identity does not unlock sheet_apply_ops on the friend's sheet`, async () => {
      const doc = friendsSheet();
      const plain = await post("/api/tools/invoke", { tool: "sheet_apply_ops", botId: BOT, args: setC1(doc.id, "plain") }, headers());
      expect(plain.json.ok).toBe(false); // the request identity has no write grant on it
      const forged = await post("/api/tools/invoke", { tool: "sheet_apply_ops", botId: BOT, callerUserId: "u_friend", args: setC1(doc.id, "forged") }, headers());
      expect(forged.json.ok).toBe(false);
      expect(forged.json.code).toBe(plain.json.code);
      expect(cell(doc.id, 0, 2)).toBe("");
    });

    it(`${name}: a body identity cannot narrow the request's authority either (same result with or without it)`, async () => {
      const doc = mySheet();
      const plain = await post("/api/tools/invoke", { tool: "read_doc", botId: BOT, args: { docId: doc.id } }, headers());
      const narrowed = await post("/api/tools/invoke", { tool: "read_doc", botId: BOT, callerUserId: "u_stranger", args: { docId: doc.id } }, headers());
      expect(plain.json.ok).toBe(true);
      expect(narrowed.json.ok).toBe(true);
      expect(JSON.stringify(narrowed.json)).toContain(SECRET);
    });
  }
});

describe("#3 batch decisions enforce the project sheet_write policy", () => {
  function lockedProjectSheet() {
    store.mutate("project", (snap) => {
      snap.projects.push({
        id: "prj_locked", name: "锁定项目", memberFriendIds: [], createdAt: Date.now(),
        contentPolicy: { allowMemberDocEdit: true, allowMemberSheetWrite: true, allowMemberMiniAppWrite: true, allowExport: true, allowExternalShare: true },
      } as never);
    });
    const doc = handleAssetAndStudioMutations(store).createDoc({ title: "项目表", kind: "sheet", projectId: "prj_locked", sheets: [tab("sh_a", "数据", [["地区", "金额"], ["华东", "100"], ["华南", "200"]])] }).doc;
    const res = invokeRegisteredTool(store, {
      tool: "sheet_apply_ops", botId: BOT,
      args: { docId: doc.id, baseVersionId: headOf(doc.id), ops: [{ op: "set_cells", sheet: { id: "sh_a" }, range: "B2:B3", values: [["110"], ["210"]] }] },
    });
    expect(res.ok, JSON.stringify(res)).toBe(true);
    const review = (res.data as { reviewDiff: { id: string; hunks: Array<{ id: string; status: string }> } }).reviewDiff;
    // the project now forbids member sheet writes
    store.mutate("lock", (snap) => {
      snap.projects.find((p) => p.id === "prj_locked")!.contentPolicy.allowMemberSheetWrite = false;
    });
    return { doc, review };
  }
  const statuses = (reviewId: string) => store.getSnapshot().reviewDiffs.find((r) => r.id === reviewId)!.hunks!.map((h) => h.status);

  for (const decision of ["reject", "accept"] as const) {
    it(`${decision} of a whole column is refused with a project-policy approval card; cells and hunks unchanged`, async () => {
      const { doc, review } = lockedProjectSheet();
      const versions = store.vault!.listVersions(doc.id).length;
      const out = await post(`/api/reviews/${review.id}/hunks-batch`, { hunkIds: review.hunks.map((h) => h.id), decision });
      expect(out.status).toBe(200);
      expect(out.json).toMatchObject({ ok: false, status: "confirmation_required", code: "PROJECT_CONTENT_POLICY" });
      expect((out.json.actionCard as { id?: string } | undefined)?.id).toBeTruthy();
      expect([cell(doc.id, 1, 1), cell(doc.id, 2, 1)]).toEqual(["110", "210"]);
      expect(statuses(review.id).every((s) => s === "pending")).toBe(true);
      expect(store.vault!.listVersions(doc.id).length).toBe(versions);
    });
  }

  it("with the policy allowing writes, the same batch revert applies", async () => {
    const { doc, review } = lockedProjectSheet();
    store.mutate("unlock", (snap) => {
      snap.projects.find((p) => p.id === "prj_locked")!.contentPolicy.allowMemberSheetWrite = true;
    });
    const out = await post(`/api/reviews/${review.id}/hunks-batch`, { hunkIds: review.hunks.map((h) => h.id), decision: "reject" });
    expect(out.status).toBe(200);
    expect(out.json.ok).toBe(true);
    expect([cell(doc.id, 1, 1), cell(doc.id, 2, 1)]).toEqual(["100", "200"]);
  });
});

describe("#1 XLSX import route without the import worker", () => {
  it("answers 503 WORKER_UNAVAILABLE, creates nothing (never parses on the main thread)", async () => {
    setXlsxImportWorkerResolverForTests(() => null);
    try {
      const wb = new ExcelJS.Workbook();
      wb.addWorksheet("表").addRow(["a", 1]);
      const base64 = Buffer.from(await wb.xlsx.writeBuffer()).toString("base64");
      const before = store.getSnapshot().docs.length;
      const r = await post("/api/docs/import-xlsx", { base64, filename: "a.xlsx" });
      expect(r.status).toBe(503);
      expect(r.json).toMatchObject({ ok: false, code: "WORKER_UNAVAILABLE" });
      expect(store.getSnapshot().docs.length).toBe(before);
    } finally {
      setXlsxImportWorkerResolverForTests(null);
    }
  });
});
