import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { diffSheetWorkbook, sheetWorkbookFingerprint, type Bot, type DocItem, type SheetTab } from "@3pace/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { resolveReviewDiff } from "../chat-engine.ts";
import { handleAssetAndStudioMutations } from "../crud-studio.ts";
import { ThreePaceStore } from "../db.ts";
import { createRequestHandler } from "../routes.ts";
import { MCP_SESSION_HEADER, issueMcpSessionToken } from "../runtime/mcp-session.ts";
import { RemoteAccessManager } from "../runtime/remote-access.ts";
import { invokeRegisteredTool } from "../tool-registry.ts";

/**
 * 6.2 收口 · server side
 *  #1 sheet list / detail / PATCH derive the caller from the authenticated request (never a body actorUserId):
 *     unpaired requests see no sheet and cannot write; a read-only sheet is never written; a forged identity
 *     never borrows another user's write grant.
 *  #2 the three review entry points (single cell, column / region batch, whole review) apply the same doc ACL,
 *     project `sheet_write` policy and baseline check; a refused / stale decision leaves body, versions and hunk
 *     states untouched — a whole-review revert never overwrites human work done after the AI edit.
 *  #3 workbook saves carry their base: desktop and phone editing different cells from the same version both land.
 */
const BOT = "bot_sheet_close";
const SECRET = "机密-回款-91%";
const LAN = { "x-test-remote-ip": "192.168.1.44" };
let dir: string;
let store: ThreePaceStore;
let server: http.Server;
let baseUrl: string;
let remote: RemoteAccessManager;

const tab = (id: string, title: string, grid: string[][]): SheetTab => ({ id, title, frozenRows: 1, frozenCols: 0, colWidths: {}, rows: grid.map((r) => r.map((raw) => ({ raw }))) });

beforeEach(async () => {
  process.env.THREE_PACE_TEST_MODE = "1";
  process.env.THREE_PACE_DEMO_SEED = "0";
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "tp-sheet-close-"));
  store = new ThreePaceStore(dir);
  store.mutate("seed_bot", (snap) => {
    snap.bots.push({
      id: BOT, name: "收口 Bot", ownerId: snap.me.id, dmThreadId: `th_dm_${BOT}`, busy: false, skillIds: [], createdAt: Date.now(),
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

const docOf = (id: string) => store.getSnapshot().docs.find((d) => d.id === id)!;
const cell = (id: string, r: number, c: number) => docOf(id).sheets?.[0]?.rows[r]?.[c]?.raw ?? "";
const headOf = (id: string) => store.vault?.getHead(id)?.versionId ?? null;
const versionCount = (id: string) => store.vault!.listVersions(id).length;
async function call(method: string, p: string, body?: unknown, headers: Record<string, string> = {}) {
  const res = await fetch(`${baseUrl}${p}`, { method, headers: { "content-type": "application/json", ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const text = await res.text();
  return { status: res.status, text, json: (text ? JSON.parse(text) : {}) as Record<string, unknown> };
}
const paired = () => ({ authorization: `Bearer ${remote.getConfig().pairToken}`, ...LAN });

function mySheet(title = "我的表"): DocItem {
  return handleAssetAndStudioMutations(store).createDoc({ title, kind: "sheet", sheets: [tab("sh_a", "数据", [["项目", "值"], ["回款", SECRET], ["华东", "100"], ["华南", "200"]])] }).doc;
}
/** a friend's sheet synced here; this node holds a READ grant only, u_friend may write */
function readOnlySheet(): DocItem {
  const doc = mySheet("好友只读表");
  store.mutate("foreign", (snap) => {
    const d = snap.docs.find((x) => x.id === doc.id)!;
    d.ownerId = "u_friend";
    d.ownerName = "Friend";
    d.ownerNodeId = "node_friend_0000";
    d.isRemoteShared = true;
    d.visibility = "private";
    d.grants = [
      { id: "g_me", targetKind: "friend", targetId: snap.me.id, access: "read" },
      { id: "g_friend", targetKind: "friend", targetId: "u_friend", access: "write" },
    ] as never;
  });
  return docOf(doc.id);
}

describe("#1 sheet list / detail / PATCH use the authenticated caller", () => {
  it("unpaired LAN: the list holds no sheet, the detail is refused, PATCH writes nothing", async () => {
    const doc = mySheet();
    const list = await call("GET", "/api/docs", undefined, LAN);
    expect(list.text).not.toContain(SECRET);
    expect(((list.json.docs as DocItem[] | undefined) ?? []).some((d) => d.kind === "sheet")).toBe(false);
    const slim = await call("GET", "/api/docs?slim=1", undefined, LAN);
    expect(((slim.json.docs as DocItem[] | undefined) ?? []).some((d) => d.id === doc.id)).toBe(false);
    const detail = await call("GET", `/api/docs/${doc.id}`, undefined, LAN);
    expect(detail.status).toBe(401);
    expect(detail.json.code).toBe("PAIRING_REQUIRED");
    expect(detail.text).not.toContain(SECRET);
    const before = versionCount(doc.id);
    const patch = await call("PATCH", `/api/docs/${doc.id}`, { sheets: [tab("sh_a", "数据", [["被改写"]])] }, LAN);
    expect(patch.status).toBe(401);
    expect(cell(doc.id, 1, 1)).toBe(SECRET);
    expect(versionCount(doc.id)).toBe(before);
  });

  it("paired device and loopback still read and write their own sheet", async () => {
    const doc = mySheet();
    for (const headers of [{}, paired()]) {
      const list = await call("GET", "/api/docs", undefined, headers);
      expect(((list.json.docs as DocItem[]) ?? []).some((d) => d.id === doc.id)).toBe(true);
      const detail = await call("GET", `/api/docs/${doc.id}`, undefined, headers);
      expect(detail.status).toBe(200);
      expect(detail.text).toContain(SECRET);
    }
    const out = await call("PATCH", `/api/docs/${doc.id}`, { sheets: [tab("sh_a", "数据", [["项目", "值"], ["回款", "已改"]])] }, paired());
    expect(out.json.ok).toBe(true);
    expect(cell(doc.id, 1, 1)).toBe("已改");
  });

  it("read-only sheet: PATCH answers with an approval card (not a 403) and writes nothing", async () => {
    const doc = readOnlySheet();
    const before = versionCount(doc.id);
    const out = await call("PATCH", `/api/docs/${doc.id}`, { sheets: [tab("sh_a", "数据", [["项目", "值"], ["回款", "偷改"]])] });
    expect(out.status).toBe(200);
    expect(out.json).toMatchObject({ ok: false, status: "confirmation_required" });
    expect((out.json.actionCard as { id?: string })?.id).toBeTruthy();
    expect(cell(doc.id, 1, 1)).toBe(SECRET);
    expect(versionCount(doc.id)).toBe(before);
  });

  it("forged identity: a body actorUserId naming the friend who may write does not unlock the read-only sheet", async () => {
    const doc = readOnlySheet();
    for (const headers of [{}, paired()]) {
      const out = await call("PATCH", `/api/docs/${doc.id}`, { actorUserId: "u_friend", sheets: [tab("sh_a", "数据", [["项目", "值"], ["回款", "冒充"]])] }, headers);
      expect(out.json.ok).toBe(false);
      expect(out.json.status).toBe("confirmation_required");
      expect(cell(doc.id, 1, 1)).toBe(SECRET);
    }
  });

  it("a bot session without read rights gets no sheet in the list and an approval card for the detail", async () => {
    const doc = mySheet();
    store.mutate("no_read", (snap) => {
      (snap.bots.find((b) => b.id === BOT)!.callPolicy as { allowChatAndRead: boolean }).allowChatAndRead = false;
    });
    const headers = { [MCP_SESSION_HEADER]: issueMcpSessionToken(BOT, null) };
    const list = await call("GET", "/api/docs", undefined, headers);
    expect(list.text).not.toContain(SECRET);
    const detail = await call("GET", `/api/docs/${doc.id}`, undefined, headers);
    expect(detail.text).not.toContain(SECRET);
    expect(detail.json).toMatchObject({ ok: false, status: "confirmation_required" });
  });
});

/* -------------------------------------------------------------------------------------------- #2 review gates */

function aiReview(doc: DocItem) {
  const res = invokeRegisteredTool(store, {
    tool: "sheet_apply_ops", botId: BOT,
    args: { docId: doc.id, baseVersionId: headOf(doc.id), ops: [{ op: "set_cells", sheet: { id: "sh_a" }, range: "B3:B4", values: [["110"], ["210"]] }] },
  });
  expect(res.ok, JSON.stringify(res)).toBe(true);
  return (res.data as { reviewDiff: { id: string; hunks: Array<{ id: string }> } }).reviewDiff;
}
function projectSheet() {
  store.mutate("project", (snap) => {
    snap.projects.push({
      id: "prj_close", name: "收口项目", memberFriendIds: [], createdAt: Date.now(),
      contentPolicy: { allowMemberDocEdit: true, allowMemberSheetWrite: true, allowMemberMiniAppWrite: true, allowExport: true, allowExternalShare: true },
    } as never);
  });
  const doc = handleAssetAndStudioMutations(store).createDoc({ title: "项目表", kind: "sheet", projectId: "prj_close", sheets: [tab("sh_a", "数据", [["地区", "金额"], ["回款", "1"], ["华东", "100"], ["华南", "200"]])] }).doc;
  const review = aiReview(doc);
  store.mutate("lock", (snap) => {
    snap.projects.find((p) => p.id === "prj_close")!.contentPolicy.allowMemberSheetWrite = false;
  });
  return { doc, review };
}
const reviewOf = (id: string) => store.getSnapshot().reviewDiffs.find((r) => r.id === id)!;
const statuses = (id: string) => reviewOf(id).hunks!.map((h) => h.status);
function frozen(docId: string, reviewId: string) {
  return { cells: JSON.stringify(docOf(docId).sheets), versions: versionCount(docId), head: headOf(docId), hunks: statuses(reviewId).join(","), status: reviewOf(reviewId).status };
}

const ENTRY_POINTS: Array<[string, (reviewId: string, hunkIds: string[], decision: "accept" | "reject", headers?: Record<string, string>) => Promise<{ status: number; json: Record<string, unknown> }>]> = [
  ["single cell", (r, h, d, headers) => call("POST", `/api/reviews/${r}/hunks/${encodeURIComponent(h[0]!)}`, { decision: d }, headers)],
  ["column batch", (r, h, d, headers) => call("POST", `/api/reviews/${r}/hunks-batch`, { hunkIds: h, decision: d }, headers)],
  ["whole review", (r, _h, d, headers) => call("POST", `/api/reviews/${r}/resolve`, { action: d === "reject" ? "revert" : "accept" }, headers)],
];

describe("#2 the three review entry points share ACL, project policy and baseline checks", () => {
  for (const [name, decide] of ENTRY_POINTS) {
    for (const decision of ["reject", "accept"] as const) {
      it(`${name} ${decision}: a locked project answers with a policy card; body, versions and hunks unchanged`, async () => {
        const { doc, review } = projectSheet();
        const before = frozen(doc.id, review.id);
        const out = await decide(review.id, review.hunks.map((h) => h.id), decision);
        expect(out.status).toBe(200);
        expect(out.json).toMatchObject({ ok: false, status: "confirmation_required", code: "PROJECT_CONTENT_POLICY" });
        expect(frozen(doc.id, review.id)).toEqual(before);
      });
    }

    it(`${name}: unpaired LAN is refused; nothing changes`, async () => {
      const doc = mySheet();
      const review = aiReview(doc);
      const before = frozen(doc.id, review.id);
      const out = await decide(review.id, review.hunks.map((h) => h.id), "reject", LAN);
      expect(out.status).toBe(401);
      expect(frozen(doc.id, review.id)).toEqual(before);
    });

    it(`${name}: a read-only sheet answers with an approval card; nothing changes`, async () => {
      const doc = mySheet("将变只读");
      const review = aiReview(doc);
      store.mutate("make_read_only", (snap) => {
        const d = snap.docs.find((x) => x.id === doc.id)!;
        d.ownerId = "u_friend";
        d.ownerNodeId = "node_friend_0000";
        d.isRemoteShared = true;
        d.visibility = "private";
        d.grants = [{ id: "g_me", targetKind: "friend", targetId: snap.me.id, access: "read" }] as never;
      });
      const before = frozen(doc.id, review.id);
      const out = await decide(review.id, review.hunks.map((h) => h.id), "reject");
      expect(out.status).toBe(200);
      expect(out.json).toMatchObject({ ok: false, status: "confirmation_required" });
      expect(frozen(doc.id, review.id)).toEqual(before);
    });

    it(`${name} reject: human work done after the AI edit makes the baseline stale (409); nothing changes`, async () => {
      const doc = mySheet();
      const review = aiReview(doc);
      // a person edits ANOTHER cell after the AI write
      const human = structuredClone(docOf(doc.id).sheets!);
      human[0]!.rows[1]![1] = { raw: "人工改过" };
      const saved = await call("PATCH", `/api/docs/${doc.id}`, { sheets: human });
      expect(saved.json.ok).toBe(true);
      const before = frozen(doc.id, review.id);
      const out = await decide(review.id, review.hunks.map((h) => h.id), "reject");
      expect(out.status).toBe(409);
      expect(out.json.code).toBe("DIFF_STALE");
      expect(frozen(doc.id, review.id)).toEqual(before);
      expect(cell(doc.id, 1, 1)).toBe("人工改过");
    });

    it(`${name} reject: on a fresh baseline the AI cells are reverted and nothing else`, async () => {
      const doc = mySheet();
      const review = aiReview(doc);
      const out = await decide(review.id, review.hunks.map((h) => h.id), "reject");
      expect(out.status).toBe(200);
      expect(out.json.ok).not.toBe(false);
      expect(cell(doc.id, 2, 1)).toBe("100");
      if (name !== "single cell") expect(cell(doc.id, 3, 1)).toBe("200");
      expect(cell(doc.id, 1, 1)).toBe(SECRET);
    });
  }

  it("resolveReviewDiff (whole revert used by message cards) refuses a stale baseline instead of restoring the old workbook", async () => {
    const doc = mySheet();
    const review = aiReview(doc);
    const human = structuredClone(docOf(doc.id).sheets!);
    human[0]!.rows[1]![1] = { raw: "人工改过" };
    handleAssetAndStudioMutations(store).patchDoc(doc.id, { sheets: human });
    const before = frozen(doc.id, review.id);
    expect(() => resolveReviewDiff(store, review.id, "revert")).toThrow(/DIFF_STALE/);
    expect(frozen(doc.id, review.id)).toEqual(before);
  });
});

/* -------------------------------------------------------------------------------------------- #3 concurrent saves */

describe("#3 workbook saves carry their base", () => {
  it("desktop and phone edit different cells from the same version: both edits land", async () => {
    const doc = mySheet();
    const base = structuredClone(docOf(doc.id).sheets!);
    const desktop = structuredClone(base);
    desktop[0]!.rows[2]![1] = { raw: "桌面 150" };
    const phone = structuredClone(base);
    phone[0]!.rows[3]![1] = { raw: "手机 250" };
    const a = await call("PATCH", `/api/docs/${doc.id}`, { sheetPatch: diffSheetWorkbook(base, desktop) });
    expect(a.status).toBe(200);
    expect(a.json.ok).toBe(true);
    const b = await call("PATCH", `/api/docs/${doc.id}`, { sheetPatch: diffSheetWorkbook(base, phone) }, paired());
    expect(b.status).toBe(200);
    expect(b.json.ok).toBe(true);
    expect([cell(doc.id, 2, 1), cell(doc.id, 3, 1), cell(doc.id, 1, 1)]).toEqual(["桌面 150", "手机 250", SECRET]);
    expect(((b.json.doc as DocItem).sheets ?? [])[0]!.rows[2]![1]!.raw).toBe("桌面 150");
  });

  it("both edit the SAME cell from the same version: the second save is a conflict (409) and changes nothing", async () => {
    const doc = mySheet();
    const base = structuredClone(docOf(doc.id).sheets!);
    const desktop = structuredClone(base);
    desktop[0]!.rows[2]![1] = { raw: "桌面" };
    const phone = structuredClone(base);
    phone[0]!.rows[2]![1] = { raw: "手机" };
    expect((await call("PATCH", `/api/docs/${doc.id}`, { sheetPatch: diffSheetWorkbook(base, desktop) })).json.ok).toBe(true);
    const versions = versionCount(doc.id);
    const b = await call("PATCH", `/api/docs/${doc.id}`, { sheetPatch: diffSheetWorkbook(base, phone) });
    expect(b.status).toBe(409);
    expect(b.json).toMatchObject({ ok: false, code: "SHEET_CONFLICT" });
    expect(b.json.conflicts).toEqual(["数据!B3"]);
    expect(cell(doc.id, 2, 1)).toBe("桌面");
    expect(versionCount(doc.id)).toBe(versions);
  });

  it("a full workbook save with a stale base fingerprint is refused (409), not only text content", async () => {
    const doc = mySheet();
    const base = structuredClone(docOf(doc.id).sheets!);
    const other = structuredClone(base);
    other[0]!.rows[3]![1] = { raw: "别处已改" };
    expect((await call("PATCH", `/api/docs/${doc.id}`, { sheetPatch: diffSheetWorkbook(base, other) })).json.ok).toBe(true);
    const mine = structuredClone(base);
    mine[0]!.rows[2]![1] = { raw: "整本覆盖" };
    const out = await call("PATCH", `/api/docs/${doc.id}`, { sheets: mine, baseSheetsFingerprint: sheetWorkbookFingerprint(base) });
    expect(out.status).toBe(409);
    expect(out.json.code).toBe("SHEET_CONFLICT");
    expect([cell(doc.id, 2, 1), cell(doc.id, 3, 1)]).toEqual(["100", "别处已改"]);
  });

  it("a malformed sheet patch is a 400 and writes nothing", async () => {
    const doc = mySheet();
    const out = await call("PATCH", `/api/docs/${doc.id}`, { sheetPatch: { v: 1, cells: [{ sheetId: "sh_a", r: -1, c: 0, before: null, after: { raw: "x" } }], tabs: [] } });
    expect(out.status).toBe(400);
    expect(cell(doc.id, 1, 1)).toBe(SECRET);
  });
});
