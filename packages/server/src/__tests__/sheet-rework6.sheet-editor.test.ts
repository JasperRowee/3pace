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
import { invokeRegisteredTool } from "../tool-registry.ts";

/**
 * 6.2 Astra REJECT round 6 · (1) a legacy sheet review (text hunks, valid afterVersionId) is only reverted as a whole
 * when the CURRENT FULL workbook still equals that AI-result version; (2) a missing baseline version keeps its 409 +
 * VERSION_NOT_FOUND all the way to the route response. Previous round 5 header:
 *
 * 6.2 Astra REJECT round 5 · a whole-sheet revert never restores the pre-AI workbook without a trusted FULL-workbook
 * baseline. A review without `afterVersionId` (legacy / vault-less) only had a first-tab raw+align summary to compare,
 * so a later human format change (bold off) was silently overwritten. Now:
 *  - no trusted baseline → 409 DIFF_STALE, body / versions / review state untouched (route AND resolveReviewDiff);
 *  - the bundled demo review `rev_va_sheet` is seeded WITH an after-version, so a human format edit after it is
 *    detected (409) while an untouched seed still reverts.
 */
const BOT = "bot_sheet_r6";
let dir: string;
let store: ThreePaceStore;
let server: http.Server;
let baseUrl: string;
let prevSeed: string | undefined;

async function boot(demo: boolean) {
  process.env.THREE_PACE_TEST_MODE = "1";
  process.env.THREE_PACE_DEMO_SEED = demo ? "1" : "0";
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "tp-sheet-r6-"));
  store = new ThreePaceStore(dir);
  store.mutate("seed_bot", (snap) => {
    snap.bots.push({
      id: BOT, name: "收口 Bot", ownerId: snap.me.id, dmThreadId: `th_dm_${BOT}`, busy: false, skillIds: [], createdAt: Date.now(),
      callPolicy: { allowedCallers: ["*"], allowChatAndRead: true, allowDocAndSheetWrite: true, allowShellExecution: false, allowMiniAppWrite: false, allowBrowserControl: false, exposeOwnerPrivateMemoryInGroups: false },
    } as unknown as Bot);
  });
  let port = 0;
  const handler = createRequestHandler(store, () => port);
  server = http.createServer((req, res) => void handler(req, res));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  const addr = server.address();
  port = typeof addr === "object" && addr ? addr.port : 0;
  baseUrl = `http://127.0.0.1:${port}`;
}
beforeEach(() => {
  prevSeed = process.env.THREE_PACE_DEMO_SEED;
});
afterEach(async () => {
  await new Promise<void>((r) => server.close(() => r()));
  store.close();
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  if (prevSeed === undefined) delete process.env.THREE_PACE_DEMO_SEED;
  else process.env.THREE_PACE_DEMO_SEED = prevSeed;
});

const docOf = (id: string) => store.getSnapshot().docs.find((d) => d.id === id)!;
const reviewOf = (id: string) => store.getSnapshot().reviewDiffs.find((r) => r.id === id)!;
const versionCount = (id: string) => store.vault!.listVersions(id).length;
async function call(method: string, p: string, body?: unknown) {
  const res = await fetch(`${baseUrl}${p}`, { method, headers: { "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const text = await res.text();
  return { status: res.status, text, json: (text ? JSON.parse(text) : {}) as Record<string, unknown> };
}
function frozen(docId: string, reviewId: string) {
  const r = reviewOf(reviewId);
  return { sheets: JSON.stringify(docOf(docId).sheets), content: docOf(docId).content, versions: versionCount(docId), hunks: (r.hunks ?? []).map((h) => h.status).join(","), status: r.status };
}
/** human format-only save (bold off on A1): raw values and alignment are unchanged */
async function unboldA1(docId: string) {
  const base = docOf(docId).sheets!;
  const next = structuredClone(base);
  next[0]!.rows[0]![0] = { ...next[0]!.rows[0]![0]!, bold: false };
  const out = await call("PATCH", `/api/docs/${docId}`, { sheetPatch: diffSheetWorkbook(base, next) });
  expect(out.json.ok, out.text).toBe(true);
  expect(docOf(docId).sheets![0]!.rows[0]![0]!.bold).toBe(false);
}

type Whole = (reviewId: string) => Promise<number>;
const WHOLE: Array<[string, Whole]> = [
  ["route", async (r) => (await call("POST", `/api/reviews/${r}/resolve`, { action: "revert" })).status],
  [
    "resolveReviewDiff",
    async (r) => {
      try {
        resolveReviewDiff(store, r, "revert");
        return 200;
      } catch (err) {
        if (/DIFF_STALE/.test(String(err))) return 409;
        const status = (err as { status?: unknown }).status;
        return typeof status === "number" ? status : 500;
      }
    },
  ],
];

const tab = (grid: string[][]): SheetTab => ({ id: "sh_a", title: "数据", frozenRows: 1, frozenCols: 0, colWidths: {}, rows: grid.map((r) => r.map((raw) => ({ raw, bold: true }))) });

/** a sheet_apply_ops review with a real afterVersionId */
async function aiReview(): Promise<{ doc: DocItem; reviewId: string }> {
  await boot(false);
  const doc = handleAssetAndStudioMutations(store).createDoc({ title: "旧式审阅", kind: "sheet", sheets: [tab([["项目", "值"], ["华东", "100"]])] }).doc;
  const res = invokeRegisteredTool(store, { tool: "sheet_apply_ops", botId: BOT, args: { docId: doc.id, baseVersionId: store.vault?.getHead(doc.id)?.versionId ?? null, ops: [{ op: "set_cells", sheet: { id: "sh_a" }, range: "B2", values: [["AI-1"]] }] } });
  expect(res.ok, JSON.stringify(res)).toBe(true);
  const reviewId = (res.data as { reviewDiff: { id: string } }).reviewDiff.id;
  expect(reviewOf(reviewId).afterVersionId).toBeTruthy();
  expect(store.vault!.getVersion(doc.id, reviewOf(reviewId).afterVersionId!)).toBeTruthy();
  return { doc, reviewId };
}

/** legacy shape: the review's hunks are TEXT hunks (summary lines), not cell hunks; afterVersionId stays valid */
async function legacyTextReview(): Promise<{ doc: DocItem; reviewId: string }> {
  const out = await aiReview();
  store.mutate("legacy_text_hunks", (snap) => {
    const r = snap.reviewDiffs.find((x) => x.id === out.reviewId)!;
    r.hunks = [{ id: `${r.id}:t0`, index: 0, anchor: { kind: "text", from: 0, to: 1, lineStart: 2, lineEnd: 2 }, op: "replace", before: "华东\t100", after: "华东\tAI-1", oldStart: 2, oldLines: 1, newStart: 2, newLines: 1, status: "pending" }] as never;
  });
  expect(reviewOf(out.reviewId).hunks![0]!.anchor.kind).toBe("text");
  return out;
}

describe("R6 #1 · legacy (text-hunk) whole revert checks the full-workbook baseline", () => {
  for (const [via, whole] of WHOLE) {
    it(`${via}: human bold-off after the AI edit → 409; body, versions and review untouched`, async () => {
      const { doc, reviewId } = await legacyTextReview();
      await unboldA1(doc.id);
      const before = frozen(doc.id, reviewId);
      expect(await whole(reviewId)).toBe(409);
      expect(frozen(doc.id, reviewId)).toEqual(before);
      expect(docOf(doc.id).sheets![0]!.rows[0]![0]!.bold).toBe(false);
      expect(reviewOf(reviewId).hunks![0]!.status).toBe("pending");
    });
    it(`${via}: untouched since the AI edit → the pre-AI workbook comes back`, async () => {
      const { doc, reviewId } = await legacyTextReview();
      expect(await whole(reviewId)).toBe(200);
      expect(docOf(doc.id).sheets![0]!.rows[1]![1]!.raw).toBe("100");
      expect(reviewOf(reviewId).status).toBe("reverted");
    });
    it(`${via}: afterVersionId that no longer exists → 409 (cannot verify), nothing written`, async () => {
      const { doc, reviewId } = await legacyTextReview();
      store.mutate("dangling_after", (snap) => {
        snap.reviewDiffs.find((x) => x.id === reviewId)!.afterVersionId = "ver_missing_r6";
      });
      const before = frozen(doc.id, reviewId);
      expect(await whole(reviewId)).toBe(409);
      expect(frozen(doc.id, reviewId)).toEqual(before);
    });
  }
});

describe("R6 #2 · a missing baseline version keeps 409 + VERSION_NOT_FOUND on the whole-review route", () => {
  for (const action of ["revert", "accept"] as const) {
    it(`${action}: HTTP 409, code VERSION_NOT_FOUND; body, versions and review untouched`, async () => {
      const { doc, reviewId } = await aiReview();
      store.mutate("dangling_after", (snap) => {
        snap.reviewDiffs.find((x) => x.id === reviewId)!.afterVersionId = "ver_missing_r6";
      });
      const before = frozen(doc.id, reviewId);
      const r = await call("POST", `/api/reviews/${reviewId}/resolve`, { action });
      expect(r.status, r.text).toBe(409);
      expect(r.json.code).toBe("VERSION_NOT_FOUND");
      expect(r.json.ok).toBe(false);
      expect(frozen(doc.id, reviewId)).toEqual(before);
    });
  }
});
