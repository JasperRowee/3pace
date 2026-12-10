import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { diffSheetWorkbook, type Bot, type DocItem, type SheetTab } from "@3pace/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { resolveReviewDiff } from "../chat-engine.ts";
import { handleAssetAndStudioMutations } from "../crud-studio.ts";
import { ThreePaceStore } from "../db.ts";
import { createRequestHandler } from "../routes.ts";
import { MCP_SESSION_HEADER, issueMcpSessionToken } from "../runtime/mcp-session.ts";
import { RemoteAccessManager } from "../runtime/remote-access.ts";
import { invokeRegisteredTool } from "../tool-registry.ts";


/**
 * 6.2 Astra REJECT round 4 · whole-review decisions on sheets
 *  #1 a review without cell hunks (structural ops only, e.g. rename_sheet) checks the AI-result baseline in the same
 *     transaction: after a human save the whole revert / accept answers 409 DIFF_STALE and leaves body, versions and
 *     review state untouched; with an intact baseline the revert restores the pre-AI workbook (structure included).
 *  #2 the whole-review path covers every review sheet_apply_ops can produce: 2,001 cell hunks accept / revert in one
 *     atomic commit (the 2,000 cap stays on the explicit column / region batch route only).
 */
const BOT = "bot_sheet_r4";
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
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "tp-sheet-r4-"));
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
function aiOps(doc: DocItem, ops: unknown[]) {
  const res = invokeRegisteredTool(store, { tool: "sheet_apply_ops", botId: BOT, args: { docId: doc.id, baseVersionId: headOf(doc.id), ops } });
  expect(res.ok, JSON.stringify(res)).toBe(true);
  return (res.data as { reviewDiff: { id: string; hunks: Array<{ id: string }> } }).reviewDiff;
}
const reviewOf = (id: string) => store.getSnapshot().reviewDiffs.find((r) => r.id === id)!;
function frozen(docId: string, reviewId: string) {
  const r = reviewOf(reviewId);
  return { sheets: JSON.stringify(docOf(docId).sheets), content: docOf(docId).content, versions: versionCount(docId), head: headOf(docId), hunks: (r.hunks ?? []).map((h) => h.status).join(","), status: r.status };
}
/** a human save after the AI edit (desktop path: cell patch against the current workbook) */
async function humanSave(docId: string, value: string) {
  const base = docOf(docId).sheets!;
  const next = structuredClone(base);
  next[0]!.rows[2]![1] = { raw: value };
  const out = await call("PATCH", `/api/docs/${docId}`, { sheetPatch: diffSheetWorkbook(base, next) });
  expect(out.json.ok, out.text).toBe(true);
}
const RENAME = [{ op: "rename_sheet", sheet: { id: "sh_a" }, title: "AI 改名" }];
const titleOf = (id: string) => docOf(id).sheets![0]!.title;

type Whole = (reviewId: string, action: "accept" | "revert") => Promise<{ status: number; json: Record<string, unknown> }>;
const WHOLE: Array<[string, Whole]> = [
  ["route", (r, a) => call("POST", `/api/reviews/${r}/resolve`, { action: a })],
  [
    "resolveReviewDiff",
    async (r, a) => {
      try {
        return { status: 200, json: resolveReviewDiff(store, r, a) as unknown as Record<string, unknown> };
      } catch (err) {
        return { status: (err as { code?: string }).code === "DIFF_STALE" ? 409 : 500, json: { error: String(err) } };
      }
    },
  ],
];

describe("#1 zero-hunk (structural) review: whole decisions check the AI-result baseline", () => {
  for (const [via, whole] of WHOLE) {
    for (const action of ["revert", "accept"] as const) {
      it(`${via} ${action} after a human save → 409 DIFF_STALE; body, versions and review untouched`, async () => {
        const doc = mySheet();
        const review = aiOps(doc, RENAME);
        expect(reviewOf(review.id).hunks ?? []).toHaveLength(0);
        expect(titleOf(doc.id)).toBe("AI 改名");
        await humanSave(doc.id, "人工-999");
        const before = frozen(doc.id, review.id);
        const out = await whole(review.id, action);
        expect(out.status).toBe(409);
        expect(frozen(doc.id, review.id)).toEqual(before);
        expect(cell(doc.id, 2, 1)).toBe("人工-999");
        expect(reviewOf(review.id).status).toBe("pending");
      });
    }

    it(`${via} revert with an intact baseline restores the pre-AI workbook (title back) in one version`, async () => {
      const doc = mySheet();
      const review = aiOps(doc, RENAME);
      const versions = versionCount(doc.id);
      const out = await whole(review.id, "revert");
      expect(out.status).toBe(200);
      expect(titleOf(doc.id)).toBe("数据");
      expect(cell(doc.id, 1, 1)).toBe(SECRET);
      expect(reviewOf(review.id).status).toBe("reverted");
      expect(versionCount(doc.id)).toBe(versions + 1);
    });

    it(`${via} accept with an intact baseline settles without touching the body`, async () => {
      const doc = mySheet();
      const review = aiOps(doc, RENAME);
      const body = JSON.stringify(docOf(doc.id).sheets);
      const out = await whole(review.id, "accept");
      expect(out.status).toBe(200);
      expect(JSON.stringify(docOf(doc.id).sheets)).toBe(body);
      expect(reviewOf(review.id).status).toBe("accepted");
    });
  }

  it("rename + cells: a whole revert restores cells AND structure; after a human save it is 409 with nothing written", async () => {
    const ops = [...RENAME, { op: "set_cells", sheet: { id: "sh_a" }, range: "B4", values: [["AI-210"]] }];
    const a = mySheet("甲");
    const ra = aiOps(a, ops);
    expect(reviewOf(ra.id).hunks).toHaveLength(1);
    expect((await call("POST", `/api/reviews/${ra.id}/resolve`, { action: "revert" })).status).toBe(200);
    expect(titleOf(a.id)).toBe("数据");
    expect(cell(a.id, 3, 1)).toBe("200");
    expect(reviewOf(ra.id).hunks!.every((h) => h.status === "rejected")).toBe(true);

    const b = mySheet("乙");
    const rb = aiOps(b, ops);
    await humanSave(b.id, "人工-1");
    const before = frozen(b.id, rb.id);
    expect((await call("POST", `/api/reviews/${rb.id}/resolve`, { action: "revert" })).status).toBe(409);
    expect(frozen(b.id, rb.id)).toEqual(before);
  });
});

describe("#2 whole decisions cover reviews above the 2,000-hunk batch cap", () => {
  const BIG = 2001;
  const bigOps = [{ op: "set_cells", sheet: { id: "sh_a" }, range: `C1:C${BIG}`, values: Array.from({ length: BIG }, (_, i) => [`v${i}`]) }];

  for (const [via, whole] of WHOLE) {
    it(`${via}: accept of ${BIG} hunks lands in one transaction`, async () => {
      const doc = mySheet();
      const review = aiOps(doc, bigOps);
      expect(reviewOf(review.id).hunks).toHaveLength(BIG);
      const versions = versionCount(doc.id);
      const out = await whole(review.id, "accept");
      expect(out.status, JSON.stringify(out.json).slice(0, 300)).toBe(200);
      expect(reviewOf(review.id).status).toBe("accepted");
      expect(reviewOf(review.id).hunks!.every((h) => h.status === "accepted")).toBe(true);
      expect(cell(doc.id, BIG - 1, 2)).toBe(`v${BIG - 1}`);
      expect(versionCount(doc.id)).toBe(versions);
    });

    it(`${via}: revert of ${BIG} hunks restores every cell in one version`, async () => {
      const doc = mySheet();
      const review = aiOps(doc, bigOps);
      const versions = versionCount(doc.id);
      const out = await whole(review.id, "revert");
      expect(out.status, JSON.stringify(out.json).slice(0, 300)).toBe(200);
      expect(reviewOf(review.id).status).toBe("reverted");
      expect(reviewOf(review.id).hunks!.every((h) => h.status === "rejected")).toBe(true);
      expect(cell(doc.id, 0, 2)).toBe("");
      expect(cell(doc.id, BIG - 1, 2)).toBe("");
      expect(cell(doc.id, 1, 1)).toBe(SECRET);
      expect(versionCount(doc.id)).toBe(versions + 1);
    });

    it(`${via}: a stale ${BIG}-hunk revert is 409 with nothing written`, async () => {
      const doc = mySheet();
      const review = aiOps(doc, bigOps);
      await humanSave(doc.id, "人工-2");
      const before = frozen(doc.id, review.id);
      expect((await whole(review.id, "revert")).status).toBe(409);
      expect(frozen(doc.id, review.id)).toEqual(before);
    });
  }

  it("the explicit column / region batch route keeps its 2,000-id cap", async () => {
    const doc = mySheet();
    const review = aiOps(doc, bigOps);
    const before = frozen(doc.id, review.id);
    const out = await call("POST", `/api/reviews/${review.id}/hunks-batch`, { hunkIds: reviewOf(review.id).hunks!.map((h) => h.id), decision: "reject" });
    expect(out.status).toBe(400);
    expect(frozen(doc.id, review.id)).toEqual(before);
  });
});
