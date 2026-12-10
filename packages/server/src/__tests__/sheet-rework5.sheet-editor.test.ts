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
 * 6.2 Astra REJECT round 5 · a whole-sheet revert never restores the pre-AI workbook without a trusted FULL-workbook
 * baseline. A review without `afterVersionId` (legacy / vault-less) only had a first-tab raw+align summary to compare,
 * so a later human format change (bold off) was silently overwritten. Now:
 *  - no trusted baseline → 409 DIFF_STALE, body / versions / review state untouched (route AND resolveReviewDiff);
 *  - the bundled demo review `rev_va_sheet` is seeded WITH an after-version, so a human format edit after it is
 *    detected (409) while an untouched seed still reverts.
 */
const BOT = "bot_sheet_r5";
let dir: string;
let store: ThreePaceStore;
let server: http.Server;
let baseUrl: string;
let prevSeed: string | undefined;

async function boot(demo: boolean) {
  process.env.THREE_PACE_TEST_MODE = "1";
  process.env.THREE_PACE_DEMO_SEED = demo ? "1" : "0";
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "tp-sheet-r5-"));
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
        return /DIFF_STALE/.test(String(err)) ? 409 : 500;
      }
    },
  ],
];

describe("bundled demo review rev_va_sheet", () => {
  for (const [via, whole] of WHOLE) {
    it(`${via}: a human bold-off after the AI edit → 409; body, versions and review untouched`, async () => {
      await boot(true);
      expect(docOf("doc_va_sheet").sheets![0]!.rows[0]![0]!.bold).toBe(true);
      await unboldA1("doc_va_sheet");
      const before = frozen("doc_va_sheet", "rev_va_sheet");
      expect(await whole("rev_va_sheet")).toBe(409);
      expect(frozen("doc_va_sheet", "rev_va_sheet")).toEqual(before);
      expect(docOf("doc_va_sheet").sheets![0]!.rows[0]![0]!.bold).toBe(false);
      expect(reviewOf("rev_va_sheet").status).toBe("pending");
    });

    it(`${via}: untouched since the AI edit → the pre-AI workbook comes back`, async () => {
      await boot(true);
      expect(reviewOf("rev_va_sheet").afterVersionId).toBeTruthy();
      expect(await whole("rev_va_sheet")).toBe(200);
      expect(docOf("doc_va_sheet").sheets![0]!.rows[1]![0]!.align).toBe("left");
      expect(reviewOf("rev_va_sheet").status).toBe("reverted");
    });
  }
});

describe("a review without afterVersionId has no trusted full-workbook baseline", () => {
  const tab = (grid: string[][]): SheetTab => ({ id: "sh_a", title: "数据", frozenRows: 1, frozenCols: 0, colWidths: {}, rows: grid.map((r) => r.map((raw) => ({ raw, bold: true }))) });
  async function legacyReview(ops: unknown[]): Promise<{ doc: DocItem; reviewId: string }> {
    await boot(false);
    const doc = handleAssetAndStudioMutations(store).createDoc({ title: "旧审阅", kind: "sheet", sheets: [tab([["项目", "值"], ["华东", "100"]])] }).doc;
    const res = invokeRegisteredTool(store, { tool: "sheet_apply_ops", botId: BOT, args: { docId: doc.id, baseVersionId: store.vault?.getHead(doc.id)?.versionId ?? null, ops } });
    expect(res.ok, JSON.stringify(res)).toBe(true);
    const reviewId = (res.data as { reviewDiff: { id: string } }).reviewDiff.id;
    store.mutate("legacy_review", (snap) => {
      const r = snap.reviewDiffs.find((x) => x.id === reviewId)!;
      delete r.afterVersionId;
      delete r.baseVersionId;
    });
    return { doc, reviewId };
  }
  const CASES: Array<[string, unknown[]]> = [
    ["zero-hunk (rename only)", [{ op: "rename_sheet", sheet: { id: "sh_a" }, title: "AI 改名" }]],
    ["cell hunks", [{ op: "set_cells", sheet: { id: "sh_a" }, range: "B2", values: [["AI-1"]] }]],
  ];
  for (const [via, whole] of WHOLE) {
    for (const [name, ops] of CASES) {
      it(`${via} · ${name}: human format edit afterwards → 409, nothing written`, async () => {
        const { doc, reviewId } = await legacyReview(ops);
        await unboldA1(doc.id);
        const before = frozen(doc.id, reviewId);
        expect(await whole(reviewId)).toBe(409);
        expect(frozen(doc.id, reviewId)).toEqual(before);
      });
      it(`${via} · ${name}: even untouched → 409 (no trusted baseline), nothing written`, async () => {
        const { doc, reviewId } = await legacyReview(ops);
        const before = frozen(doc.id, reviewId);
        expect(await whole(reviewId)).toBe(409);
        expect(frozen(doc.id, reviewId)).toEqual(before);
      });
    }
  }
});
