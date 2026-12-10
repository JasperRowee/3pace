import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import type { Bot, DocItem, SheetTab } from "@3pace/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { resolveActionCard } from "../chat-engine.ts";
import { handleAssetAndStudioMutations } from "../crud-studio.ts";
import { ThreePaceStore } from "../db.ts";
import { createRequestHandler } from "../routes.ts";
import { RemoteAccessManager } from "../runtime/remote-access.ts";
import { invokeRegisteredTool } from "../tool-registry.ts";

/**
 * Astra REJECT round 2 · server:
 *  #1 /api/tools/invoke resolves the trusted request identity BEFORE dispatch: an unpaired LAN caller gets 401
 *     PAIRING_REQUIRED even when LAN access without pairing is allowed for the rest of the API;
 *  #2 a one-time approval of sheet_apply_ops is bound to caller + target doc + base version + ops fingerprint and
 *     only releases exactly that write; a stale base is HTTP 409 with the current headVersionId.
 */
const BOT = "bot_sheet_r2";
const SECRET = "机密-利润-91%";
const LAN = { "x-test-remote-ip": "192.168.1.23" };
let dir: string;
let store: ThreePaceStore;
let server: http.Server;
let baseUrl: string;

const tab = (id: string, title: string, grid: string[][]): SheetTab => ({ id, title, frozenRows: 1, frozenCols: 0, colWidths: {}, rows: grid.map((r) => r.map((raw) => ({ raw }))) });

beforeEach(async () => {
  process.env.THREE_PACE_TEST_MODE = "1";
  process.env.THREE_PACE_DEMO_SEED = "0";
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "tp-sheet-r2-"));
  store = new ThreePaceStore(dir);
  store.mutate("seed_bot", (snap) => {
    snap.bots.push({
      id: BOT, name: "表格 Bot", ownerId: snap.me.id, dmThreadId: `th_dm_${BOT}`, busy: false, skillIds: [], createdAt: Date.now(),
      callPolicy: { allowedCallers: ["*"], allowChatAndRead: true, allowDocAndSheetWrite: false, allowShellExecution: false, allowMiniAppWrite: false, allowBrowserControl: false, exposeOwnerPrivateMemoryInGroups: false },
    } as unknown as Bot);
  });
  let port = 0;
  const handler = createRequestHandler(store, () => port, undefined, new RemoteAccessManager(dir, () => port, { autoStart: false }));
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

function sheetDoc(title = "经营表"): DocItem {
  const doc = handleAssetAndStudioMutations(store).createDoc({
    title,
    kind: "sheet",
    sheets: [tab("sh_a", "数据", [["项目", "值"], ["利润", SECRET]])],
  }).doc;
  store.mutate("grant", (snap) => {
    const d = snap.docs.find((x) => x.id === doc.id)!;
    d.grants = [{ targetKind: "friend", targetId: "u_friend", access: "write" } as never, { targetKind: "friend", targetId: "u_other", access: "write" } as never];
  });
  return store.getSnapshot().docs.find((d) => d.id === doc.id)!;
}
const headOf = (id: string) => store.vault?.getHead(id)?.versionId ?? null;
const cell = (id: string, r: number, c: number) => store.getSnapshot().docs.find((d) => d.id === id)!.sheets?.[0]?.rows[r]?.[c]?.raw ?? "";
const invoke = async (body: unknown, headers: Record<string, string> = {}) => {
  const res = await fetch(`${baseUrl}/api/tools/invoke`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
  return { status: res.status, json: (await res.json()) as Record<string, unknown> };
};
const setC1 = (docId: string, value: string, base: string | null = headOf(docId)) => ({
  docId,
  baseVersionId: base,
  ops: [{ op: "set_cells", sheet: { id: "sh_a" }, range: "C1", values: [[value]] }],
});
const call = (args: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
  invokeRegisteredTool(store, { tool: "sheet_apply_ops", botId: BOT, callerUserId: "u_friend", ...extra, args } as never);

describe("#1 /api/tools/invoke · trusted request identity before dispatch", () => {
  it("an unpaired LAN caller cannot read a sheet through the generic tool endpoint", async () => {
    const doc = sheetDoc();
    const r = await invoke({ tool: "read_doc", args: { docId: doc.id } }, LAN);
    expect(r.status).toBe(401);
    expect(r.json.code).toBe("PAIRING_REQUIRED");
    expect(JSON.stringify(r.json)).not.toContain(SECRET);
  });

  it("an unpaired LAN caller cannot write a sheet (and a forged callerUserId does not help)", async () => {
    const doc = sheetDoc();
    const r = await invoke({ tool: "sheet_apply_ops", callerUserId: store.getSnapshot().me.id, args: setC1(doc.id, "lan") }, LAN);
    expect(r.status).toBe(401);
    expect(cell(doc.id, 0, 2)).toBe("");
  });

  it("the loopback owner still reads through the endpoint", async () => {
    const doc = sheetDoc();
    const r = await invoke({ tool: "read_doc", args: { docId: doc.id } });
    expect(r.status).toBe(200);
    expect(JSON.stringify(r.json)).toContain(SECRET);
  });

  it("a stale base version is HTTP 409 DIFF_STALE carrying the current headVersionId", async () => {
    store.mutate("allow", (snap) => {
      snap.bots.find((b) => b.id === BOT)!.callPolicy!.allowDocAndSheetWrite = true;
    });
    const doc = sheetDoc();
    const head = headOf(doc.id);
    expect((await invoke({ tool: "sheet_apply_ops", botId: BOT, args: setC1(doc.id, "first", head) })).status).toBe(200);
    const r = await invoke({ tool: "sheet_apply_ops", botId: BOT, args: setC1(doc.id, "second", head) });
    expect(r.status).toBe(409);
    expect(r.json.code).toBe("DIFF_STALE");
    expect(r.json.headVersionId).toBe(headOf(doc.id));
    expect(cell(doc.id, 0, 2)).toBe("first");
  });
});

describe("#2 one-time approval is bound to caller + doc + base version + ops", () => {
  function approvedFor(args: Record<string, unknown>, extra: Record<string, unknown> = {}): string {
    const denied = call(args, extra);
    expect(denied.ok).toBe(false);
    const id = (denied.actionCard as { id?: string } | undefined)?.id;
    expect(id).toBeTruthy();
    resolveActionCard(store, id!, "approved_once");
    return id!;
  }

  it("different ops are not released by the approval", () => {
    const doc = sheetDoc();
    const card = approvedFor(setC1(doc.id, "reviewed"));
    const swapped = call({ ...setC1(doc.id, "reviewed"), ops: [{ op: "set_cells", sheet: { id: "sh_a" }, range: "B2", values: [["清空"]] }] }, { approvedCardId: card });
    expect(swapped.ok).toBe(false);
    expect(cell(doc.id, 1, 1)).toBe(SECRET);
    // the reviewed write itself still goes through once
    expect(call(setC1(doc.id, "reviewed"), { approvedCardId: card })).toMatchObject({ ok: true, status: "executed" });
    expect(cell(doc.id, 0, 2)).toBe("reviewed");
  });

  it("another target sheet is not released by the approval", () => {
    const a = sheetDoc("表 A");
    const b = sheetDoc("表 B");
    const card = approvedFor(setC1(a.id, "x"));
    const other = call(setC1(b.id, "x"), { approvedCardId: card });
    expect(other.ok).toBe(false);
    expect(cell(b.id, 0, 2)).toBe("");
  });

  it("another caller is not released by the approval", () => {
    const doc = sheetDoc();
    const card = approvedFor(setC1(doc.id, "x"));
    const res = call(setC1(doc.id, "x"), { approvedCardId: card, callerUserId: "u_other" });
    expect(res.ok).toBe(false);
    expect(cell(doc.id, 0, 2)).toBe("");
  });

  it("another base version is not released by the approval", () => {
    const doc = sheetDoc();
    const card = approvedFor(setC1(doc.id, "x"));
    const res = call(setC1(doc.id, "x", "ver_forged"), { approvedCardId: card });
    expect(res.ok).toBe(false);
    expect(cell(doc.id, 0, 2)).toBe("");
  });

  it("the approval is consumed in the same transaction: a replay is refused", () => {
    const doc = sheetDoc();
    const card = approvedFor(setC1(doc.id, "once"));
    expect(call(setC1(doc.id, "once"), { approvedCardId: card }).ok).toBe(true);
    const replay = call(setC1(doc.id, "once"), { approvedCardId: card });
    expect(replay.ok).toBe(false);
  });
});
