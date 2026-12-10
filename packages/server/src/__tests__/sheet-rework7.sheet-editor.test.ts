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
 * 6.2 Astra final review (round 7) · (1) a legacy (text-hunk) whole ACCEPT checks the full-workbook baseline too; (2) every
 * sheet decision error carries the real current head version. Round 6 header:
 *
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
const BOT = "bot_sheet_r7";
let dir: string;
let store: ThreePaceStore;
let server: http.Server;
let baseUrl: string;
let prevSeed: string | undefined;

async function boot(demo: boolean) {
  process.env.THREE_PACE_TEST_MODE = "1";
  process.env.THREE_PACE_DEMO_SEED = demo ? "1" : "0";
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "tp-sheet-r7-"));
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

type Via = (reviewId: string, action: "accept" | "revert") => Promise<{ status: number; code?: string; headVersionId?: string | null }>;
const VIA: Array<[string, Via]> = [
  [
    "route",
    async (r, action) => {
      const out = await call("POST", `/api/reviews/${r}/resolve`, { action });
      return { status: out.status, code: out.json.code as string | undefined, headVersionId: out.json.headVersionId as string | null | undefined };
    },
  ],
  [
    "resolveReviewDiff",
    async (r, action) => {
      try {
        resolveReviewDiff(store, r, action);
        return { status: 200 };
      } catch (err) {
        const e = err as { status?: number; code?: string; headVersionId?: string | null };
        return { status: typeof e.status === "number" ? e.status : /DIFF_STALE/.test(String(err)) ? 409 : 500, code: e.code, headVersionId: e.headVersionId };
      }
    },
  ],
];
const headOf = (docId: string) => store.vault!.getHead(docId)!.versionId;
const dangle = (reviewId: string) =>
  store.mutate("dangling_after", (snap) => {
    snap.reviewDiffs.find((x) => x.id === reviewId)!.afterVersionId = "ver_missing_r7";
  });

describe("R7 #1 · legacy (text-hunk) whole ACCEPT and REVERT both check the full-workbook baseline", () => {
  for (const [via, decide] of VIA) {
    for (const action of ["accept", "revert"] as const) {
      it(`${via} · ${action}: human bold-off after the AI edit → 409 DIFF_STALE with the head; nothing changes`, async () => {
        const { doc, reviewId } = await legacyTextReview();
        await unboldA1(doc.id);
        const before = frozen(doc.id, reviewId);
        const out = await decide(reviewId, action);
        expect(out.status).toBe(409);
        expect(out.code).toBe("DIFF_STALE");
        expect(out.headVersionId).toBe(headOf(doc.id));
        expect(frozen(doc.id, reviewId)).toEqual(before);
        expect(reviewOf(reviewId).status).toBe("pending");
        expect(reviewOf(reviewId).hunks![0]!.status).toBe("pending");
      });
      it(`${via} · ${action}: afterVersionId that does not exist → 409 VERSION_NOT_FOUND with the head; nothing changes`, async () => {
        const { doc, reviewId } = await legacyTextReview();
        dangle(reviewId);
        const before = frozen(doc.id, reviewId);
        const out = await decide(reviewId, action);
        expect(out.status).toBe(409);
        expect(out.code).toBe("VERSION_NOT_FOUND");
        expect(out.headVersionId).toBe(headOf(doc.id));
        expect(frozen(doc.id, reviewId)).toEqual(before);
      });
    }
    it(`${via} · accept: untouched since the AI edit → accepted, AI cells kept`, async () => {
      const { doc, reviewId } = await legacyTextReview();
      expect((await decide(reviewId, "accept")).status).toBe(200);
      expect(reviewOf(reviewId).status).toBe("accepted");
      expect(docOf(doc.id).sheets![0]!.rows[1]![1]!.raw).toBe("AI-1");
    });
  }
});

describe("R7 #2 · a missing AI-result version: every decision entry answers 409 VERSION_NOT_FOUND with the REAL head", () => {
  const entries: Array<[string, (reviewId: string, hunkId: string) => Promise<Awaited<ReturnType<typeof call>>>]> = [
    ["whole revert", (r) => call("POST", `/api/reviews/${r}/resolve`, { action: "revert" })],
    ["whole accept", (r) => call("POST", `/api/reviews/${r}/resolve`, { action: "accept" })],
    ["single cell reject", (r, h) => call("POST", `/api/reviews/${r}/hunks/${encodeURIComponent(h)}`, { decision: "reject" })],
    ["single cell accept", (r, h) => call("POST", `/api/reviews/${r}/hunks/${encodeURIComponent(h)}`, { decision: "accept" })],
    ["batch reject", (r, h) => call("POST", `/api/reviews/${r}/hunks-batch`, { decision: "reject", hunkIds: [h] })],
    ["batch accept", (r, h) => call("POST", `/api/reviews/${r}/hunks-batch`, { decision: "accept", hunkIds: [h] })],
  ];
  for (const [name, decide] of entries) {
    it(`${name}: 409, VERSION_NOT_FOUND, headVersionId = current head; nothing changes`, async () => {
      const { doc, reviewId } = await aiReview();
      dangle(reviewId);
      const head = headOf(doc.id);
      expect(head).toBeTruthy();
      const before = frozen(doc.id, reviewId);
      const r = await decide(reviewId, reviewOf(reviewId).hunks![0]!.id);
      expect(r.status, r.text).toBe(409);
      expect(r.json.code).toBe("VERSION_NOT_FOUND");
      expect(r.json.headVersionId).toBe(head);
      expect(frozen(doc.id, reviewId)).toEqual(before);
    });
  }
  it("stale (DIFF_STALE) answers carry the same head on whole, single and batch", async () => {
    for (const path of ["resolve", "hunk", "batch"] as const) {
      const { doc, reviewId } = await aiReview();
      await unboldA1(doc.id);
      const h = reviewOf(reviewId).hunks![0]!.id;
      const r =
        path === "resolve"
          ? await call("POST", `/api/reviews/${reviewId}/resolve`, { action: "revert" })
          : path === "hunk"
            ? await call("POST", `/api/reviews/${reviewId}/hunks/${encodeURIComponent(h)}`, { decision: "reject" })
            : await call("POST", `/api/reviews/${reviewId}/hunks-batch`, { decision: "reject", hunkIds: [h] });
      expect(r.status, `${path}: ${r.text}`).toBe(409);
      expect(r.json.code, path).toBe("DIFF_STALE");
      expect(r.json.headVersionId, path).toBe(headOf(doc.id));
      await new Promise<void>((res) => server.close(() => res()));
      store.close();
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
    await boot(false); // afterEach closes one server
  });
});

/*
 * R8 · a whole REVERT restores the pre-AI workbook only when that workbook is recoverable in the same transaction:
 * the saved review snapshot (legacy shape: required), or — cell reviews — the per-cell fallback proven exact against
 * the pre-AI checkpoint. Otherwise 409 VERSION_NOT_FOUND with the real head, zero writes.
 */
const dropSnapshot = (reviewId: string) =>
  (store as unknown as { db: { prepare(sql: string): { run(...a: unknown[]): unknown } } }).db.prepare("DELETE FROM review_snapshots WHERE review_id = ?").run(reviewId);
const corruptSnapshot = (reviewId: string, json: string) =>
  (store as unknown as { db: { prepare(sql: string): { run(...a: unknown[]): unknown } } }).db.prepare("UPDATE review_snapshots SET before_sheets_json = ? WHERE review_id = ?").run(json, reviewId);
const b2 = (docId: string) => docOf(docId).sheets![0]!.rows[1]![1]!.raw;
/** R9: rewrite the stored snapshot through `f` (keeps the workbook / tab / row SHAPE, breaks a value inside) */
const mangleSnapshot = (reviewId: string, f: (sheets: Array<Record<string, unknown>>) => void) => {
  const db = (store as unknown as { db: { prepare(sql: string): { get(...a: unknown[]): unknown; run(...a: unknown[]): unknown } } }).db;
  const row = db.prepare("SELECT before_sheets_json FROM review_snapshots WHERE review_id = ?").get(reviewId) as { before_sheets_json: string };
  const sheets = JSON.parse(row.before_sheets_json) as Array<Record<string, unknown>>;
  f(sheets);
  corruptSnapshot(reviewId, JSON.stringify(sheets));
};
type Rows = Array<Array<Record<string, unknown> | null>>;
const SHAPED_BROKEN: Array<[string, (sheets: Array<Record<string, unknown>>) => void]> = [
  ["a cell raw is the number 12", (s) => ((s[0]!.rows as Rows)[1]![1]!.raw = 12)],
  ["a cell without raw", (s) => delete (s[0]!.rows as Rows)[0]![0]!.raw],
  ["a cell that is a string", (s) => (((s[0]!.rows as unknown[][])[0]![0] = "项目"))],
  ["a cell flag of the wrong type (bold: \"yes\")", (s) => ((s[0]!.rows as Rows)[0]![0]!.bold = "yes")],
  ["a cell enum out of range (align: \"middle\")", (s) => ((s[0]!.rows as Rows)[0]![0]!.align = "middle")],
  ["a tab title that is a number", (s) => (s[0]!.title = 7)],
  ["frozenRows -1", (s) => (s[0]!.frozenRows = -1)],
  ["colWidths with a string width", (s) => (s[0]!.colWidths = { 0: "wide" })],
  ["merges entry without a range", (s) => (s[0]!.merges = [{}])],
  ["conditional format with an unknown rule", (s) => (s[0]!.conditionalFormats = [{ id: "cf", range: "A1", rule: { kind: "bogus" }, style: {} }])],
  ["hiddenRows with a fraction", (s) => (s[0]!.hiddenRows = [1.5])],
  ["two tabs with the same id", (s) => s.push(structuredClone(s[0]!))],
];

describe("R8 #1 · legacy whole REVERT needs a recoverable pre-AI workbook snapshot", () => {
  const BROKEN: Array<[string, (reviewId: string) => void]> = [
    ["snapshot removed", dropSnapshot],
    ["snapshot not JSON", (r) => corruptSnapshot(r, "{oops")],
    ["snapshot not a workbook", (r) => corruptSnapshot(r, JSON.stringify({ rows: [] }))],
    ["snapshot an empty workbook", (r) => corruptSnapshot(r, "[]")],
    // R9: the SHAPE survives (tabs + row arrays), a value inside does not — the full workbook is checked
    ...SHAPED_BROKEN.map(([label, f]) => [`snapshot shaped but ${label}`, (r: string) => mangleSnapshot(r, f)] as [string, (reviewId: string) => void]),
  ];
  for (const [via, decide] of VIA) {
    for (const [label, breakIt] of BROKEN) {
      it(`${via} · ${label} → 409 VERSION_NOT_FOUND with the head; body, workbook, versions and review untouched`, async () => {
        const { doc, reviewId } = await legacyTextReview();
        breakIt(reviewId);
        const before = frozen(doc.id, reviewId);
        const out = await decide(reviewId, "revert");
        expect(out.status).toBe(409);
        expect(out.code).toBe("VERSION_NOT_FOUND");
        expect(out.headVersionId).toBe(headOf(doc.id));
        expect(frozen(doc.id, reviewId)).toEqual(before);
        expect(reviewOf(reviewId).status).toBe("pending");
        expect(b2(doc.id)).toBe("AI-1");
      });
    }
    it(`${via} · snapshot intact → revert restores the pre-AI workbook (B2 = 100)`, async () => {
      const { doc, reviewId } = await legacyTextReview();
      const out = await decide(reviewId, "revert");
      expect(out.status).toBe(200);
      expect(b2(doc.id)).toBe("100");
      expect(reviewOf(reviewId).status).toBe("reverted");
    });
  }
});

describe("R8 #1 (adjacent) · cell-review whole REVERT without its snapshot", () => {
  async function structuralReview(): Promise<{ doc: DocItem; reviewId: string }> {
    await boot(false);
    const doc = handleAssetAndStudioMutations(store).createDoc({ title: "结构审阅", kind: "sheet", sheets: [tab([["项目", "值"], ["华东", "100"]])] }).doc;
    const res = invokeRegisteredTool(store, { tool: "sheet_apply_ops", botId: BOT, args: { docId: doc.id, baseVersionId: store.vault?.getHead(doc.id)?.versionId ?? null, ops: [{ op: "rename_sheet", sheet: { id: "sh_a" }, title: "AI 改名" }] } });
    expect(res.ok, JSON.stringify(res)).toBe(true);
    return { doc, reviewId: (res.data as { reviewDiff: { id: string } }).reviewDiff.id };
  }
  const resolve = (r: string) => call("POST", `/api/reviews/${r}/resolve`, { action: "revert" });

  it("structural (zero-hunk) review, snapshot removed → 409 VERSION_NOT_FOUND + head; title stays, nothing written", async () => {
    const { doc, reviewId } = await structuralReview();
    expect(reviewOf(reviewId).hunks ?? []).toHaveLength(0);
    dropSnapshot(reviewId);
    const before = frozen(doc.id, reviewId);
    const out = await resolve(reviewId);
    expect(out.status, out.text).toBe(409);
    expect(out.json.code).toBe("VERSION_NOT_FOUND");
    expect(out.json.headVersionId).toBe(headOf(doc.id));
    expect(frozen(doc.id, reviewId)).toEqual(before);
    expect(docOf(doc.id).sheets![0]!.title).toBe("AI 改名");
    expect(reviewOf(reviewId).status).toBe("pending");
  });

  it("structural review, snapshot intact → revert restores the title", async () => {
    const { doc, reviewId } = await structuralReview();
    const out = await resolve(reviewId);
    expect(out.status, out.text).toBe(200);
    expect(docOf(doc.id).sheets![0]!.title).toBe("数据");
  });

  it("cell-only review, snapshot removed → per-cell fallback proven exact against the pre-AI version: B2 back to 100", async () => {
    const { doc, reviewId } = await aiReview();
    dropSnapshot(reviewId);
    const out = await resolve(reviewId);
    expect(out.status, out.text).toBe(200);
    expect(b2(doc.id)).toBe("100");
    expect(reviewOf(reviewId).status).toBe("reverted");
  });

  it("cell-only review, snapshot AND pre-AI version gone → 409 VERSION_NOT_FOUND + head, nothing written", async () => {
    const { doc, reviewId } = await aiReview();
    dropSnapshot(reviewId);
    store.mutate("dangling_base", (snap) => {
      snap.reviewDiffs.find((x) => x.id === reviewId)!.baseVersionId = "ver_missing_base";
    });
    const before = frozen(doc.id, reviewId);
    const out = await resolve(reviewId);
    expect(out.status, out.text).toBe(409);
    expect(out.json.code).toBe("VERSION_NOT_FOUND");
    expect(out.json.headVersionId).toBe(headOf(doc.id));
    expect(frozen(doc.id, reviewId)).toEqual(before);
    expect(b2(doc.id)).toBe("AI-1");
  });
});

describe("R9 · cell-review whole REVERT with a SHAPED but corrupt snapshot", () => {
  async function structuralReview(): Promise<{ doc: DocItem; reviewId: string }> {
    await boot(false);
    const doc = handleAssetAndStudioMutations(store).createDoc({ title: "结构审阅", kind: "sheet", sheets: [tab([["项目", "值"], ["华东", "100"]])] }).doc;
    const res = invokeRegisteredTool(store, { tool: "sheet_apply_ops", botId: BOT, args: { docId: doc.id, baseVersionId: store.vault?.getHead(doc.id)?.versionId ?? null, ops: [{ op: "rename_sheet", sheet: { id: "sh_a" }, title: "AI 改名" }] } });
    expect(res.ok, JSON.stringify(res)).toBe(true);
    return { doc, reviewId: (res.data as { reviewDiff: { id: string } }).reviewDiff.id };
  }
  const resolve = (r: string) => call("POST", `/api/reviews/${r}/resolve`, { action: "revert" });
  const allRawStrings = (docId: string) => docOf(docId).sheets!.every((t) => t.rows.every((row) => row.every((c) => !c || typeof c.raw === "string")));

  for (const [label, f] of SHAPED_BROKEN) {
    it(`structural review, snapshot ${label} → 409 VERSION_NOT_FOUND + head; workbook, versions, review untouched`, async () => {
      const { doc, reviewId } = await structuralReview();
      mangleSnapshot(reviewId, f);
      const before = frozen(doc.id, reviewId);
      const out = await resolve(reviewId);
      expect(out.status, out.text).toBe(409);
      expect(out.json.code).toBe("VERSION_NOT_FOUND");
      expect(out.json.headVersionId).toBe(headOf(doc.id));
      expect(frozen(doc.id, reviewId)).toEqual(before);
      expect(docOf(doc.id).sheets![0]!.title).toBe("AI 改名");
    });
  }

  it("cell-only review, snapshot raw = 12 (number) → never written: the proven per-cell fallback restores string cells", async () => {
    const { doc, reviewId } = await aiReview();
    mangleSnapshot(reviewId, (s) => ((s[0]!.rows as Rows)[1]![1]!.raw = 12));
    const v0 = versionCount(doc.id);
    const out = await resolve(reviewId);
    expect(out.status, out.text).toBe(200);
    expect(b2(doc.id)).toBe("100");
    expect(allRawStrings(doc.id)).toBe(true);
    expect(reviewOf(reviewId).status).toBe("reverted");
    expect(versionCount(doc.id)).toBeGreaterThanOrEqual(v0);
  });

  it("cell-only review, corrupt snapshot AND pre-AI version gone → 409 VERSION_NOT_FOUND + head, nothing written", async () => {
    const { doc, reviewId } = await aiReview();
    mangleSnapshot(reviewId, (s) => ((s[0]!.rows as Rows)[1]![1]!.raw = 12));
    store.mutate("dangling_base", (snap) => {
      snap.reviewDiffs.find((x) => x.id === reviewId)!.baseVersionId = "ver_missing_base";
    });
    const before = frozen(doc.id, reviewId);
    const out = await resolve(reviewId);
    expect(out.status, out.text).toBe(409);
    expect(out.json.code).toBe("VERSION_NOT_FOUND");
    expect(out.json.headVersionId).toBe(headOf(doc.id));
    expect(frozen(doc.id, reviewId)).toEqual(before);
    expect(b2(doc.id)).toBe("AI-1");
  });
});

describe("R9 (adjacent) · a stored cell hunk whose before / after is not a string is never written back", () => {
  const ENTRIES: Array<[string, (r: string, h: string) => ReturnType<typeof call>]> = [
    ["single cell reject", (r, h) => call("POST", `/api/reviews/${r}/hunks/${encodeURIComponent(h)}`, { decision: "reject" })],
    ["batch reject", (r, h) => call("POST", `/api/reviews/${r}/hunks-batch`, { decision: "reject", hunkIds: [h] })],
    ["whole reject", (r) => call("POST", `/api/reviews/${r}/resolve`, { action: "revert" })],
  ];
  for (const [label, decide] of ENTRIES) {
    it(`${label}: hunk.before = 12 (number) → 409 DIFF_STALE + head; workbook, versions, review and hunks untouched`, async () => {
      const { doc, reviewId } = await aiReview();
      dropSnapshot(reviewId); // whole reject would otherwise restore the (valid) snapshot without reading hunk.before
      store.mutate("corrupt_hunk", (snap) => {
        (snap.reviewDiffs.find((x) => x.id === reviewId)!.hunks![0] as unknown as { before: unknown }).before = 12;
      });
      const hunkId = reviewOf(reviewId).hunks![0]!.id;
      const before = frozen(doc.id, reviewId);
      const out = await decide(reviewId, hunkId);
      expect(out.status, out.text).toBe(409);
      expect(out.json.code).toBe("DIFF_STALE");
      expect(out.json.headVersionId).toBe(headOf(doc.id));
      expect(frozen(doc.id, reviewId)).toEqual(before);
      expect(b2(doc.id)).toBe("AI-1");
    });
  }
});

/*
 * R10 #1 · a whole decision is idempotent for the SAME terminal state (accept on accepted, revert on reverted: 200 with
 * the existing result, nothing written) and mutually exclusive across states (revert on accepted / accept on
 * reverted: 409 DIFF_STALE + head, nothing written) — for the legacy text-hunk shape AND cell reviews.
 */
describe("R10 #1 · whole accept / revert retries are idempotent, the opposite decision is refused", () => {
  const resolve = (r: string, action: "accept" | "revert") => call("POST", `/api/reviews/${r}/resolve`, { action });
  for (const [shape, make] of [["legacy text-hunk", legacyTextReview], ["cell", aiReview]] as const) {
    for (const action of ["accept", "revert"] as const) {
      const done = action === "accept" ? "accepted" : "reverted";
      it(`${shape} · ${action} then ${action} again → 200 both times, second call writes nothing`, async () => {
        const { doc, reviewId } = await make();
        const first = await resolve(reviewId, action);
        expect(first.status, first.text).toBe(200);
        expect(reviewOf(reviewId).status).toBe(done);
        const after1 = frozen(doc.id, reviewId);
        const head1 = headOf(doc.id);
        const again = await resolve(reviewId, action);
        expect(again.status, again.text).toBe(200);
        expect((again.json.review as { status: string }).status).toBe(done);
        expect(frozen(doc.id, reviewId)).toEqual(after1);
        expect(headOf(doc.id)).toBe(head1);
      });
      const opposite = action === "accept" ? "revert" : "accept";
      it(`${shape} · ${action} then ${opposite} → 409 DIFF_STALE + head, nothing written`, async () => {
        const { doc, reviewId } = await make();
        expect((await resolve(reviewId, action)).status).toBe(200);
        const after1 = frozen(doc.id, reviewId);
        const out = await resolve(reviewId, opposite);
        expect(out.status, out.text).toBe(409);
        expect(out.json.code).toBe("DIFF_STALE");
        expect(out.json.headVersionId).toBe(headOf(doc.id));
        expect(frozen(doc.id, reviewId)).toEqual(after1);
        expect(reviewOf(reviewId).status).toBe(done);
      });
    }
  }
});

/*
 * R10 #2 · every conditional format / filter / chart the editor can save survives the strict snapshot check: save the
 * format panel's rules (top_n 2.5 included) the way the desktop does → AI rename → whole revert restores it all.
 */
describe("R10 #2 · saved formats → AI rename → whole revert (snapshot check accepts what the editor writes)", () => {
  // exactly what FormatInspector.buildRule produces for each kind (+ the style it sends)
  const PANEL_RULES: Array<[unknown, Record<string, unknown>]> = [
    [{ kind: "cell", op: "gt", a: "100" }, { fill: "warn-soft" }],
    [{ kind: "cell", op: "lt", a: "abc" }, { fill: "ok-soft" }],
    [{ kind: "cell", op: "eq", a: "=B2" }, { fill: "danger-soft" }],
    [{ kind: "text_contains", text: "华" }, { fill: "subtle" }],
    [{ kind: "duplicate" }, { fill: "card" }],
    [{ kind: "top_n", n: 2.5 }, { fill: "raised" }],
    [{ kind: "top_n", n: Math.max(1, Math.min(1000, Number("0.25") || 10)) }, { fill: "warn-soft" }],
    [{ kind: "data_bar" }, {}],
    [{ kind: "scale" }, {}],
  ];
  it("panel rules + filter + chart saved via the desktop PATCH, AI renames the tab, whole revert → 200 and all formats intact", async () => {
    const { doc } = await aiReview(); // boots + a doc; its own review is not used
    const base = docOf(doc.id).sheets!;
    const ops = [
      ...PANEL_RULES.map(([rule, style]) => ({ op: "add_conditional_format", sheet: { id: "sh_a" }, rule: { range: "B1:B2", rule, style } })),
      { op: "set_filter", sheet: { id: "sh_a" }, filter: { range: "A1:B2", criteria: { 0: { op: "contains", arg: "华" } } } },
      { op: "add_chart", sheet: { id: "sh_a" }, chart: { kind: "bar", source: "A1:B2", anchor: { row: 0, col: 3, w: 420, h: 260 } } },
    ];
    const { applySheetOps } = await import("@3pace/shared");
    const applied = applySheetOps(base, ops as never);
    expect(applied.ok, JSON.stringify(applied)).toBe(true);
    if (!applied.ok) return;
    const saved = await call("PATCH", `/api/docs/${doc.id}`, { sheetPatch: diffSheetWorkbook(base, applied.sheets) });
    expect(saved.json.ok, saved.text).toBe(true);
    const formats = JSON.stringify(docOf(doc.id).sheets![0]!.conditionalFormats);
    expect(formats).toContain('"n":2.5');

    const res = invokeRegisteredTool(store, { tool: "sheet_apply_ops", botId: BOT, args: { docId: doc.id, baseVersionId: store.vault?.getHead(doc.id)?.versionId ?? null, ops: [{ op: "rename_sheet", sheet: { id: "sh_a" }, title: "AI 改名" }] } });
    expect(res.ok, JSON.stringify(res)).toBe(true);
    const reviewId = (res.data as { reviewDiff: { id: string } }).reviewDiff.id;
    expect(docOf(doc.id).sheets![0]!.title).toBe("AI 改名");

    const out = await call("POST", `/api/reviews/${reviewId}/resolve`, { action: "revert" });
    expect(out.status, out.text).toBe(200);
    const tab0 = docOf(doc.id).sheets![0]!;
    expect(tab0.title).toBe("数据");
    expect(JSON.stringify(tab0.conditionalFormats)).toBe(formats);
    expect(tab0.filter?.criteria).toEqual({ 0: { op: "contains", arg: "华" } });
    expect(tab0.charts?.[0]?.anchor).toEqual({ row: 0, col: 3, w: 420, h: 260 });
    expect(reviewOf(reviewId).status).toBe("reverted");
  });
});

describe("R11 · one conditional-format operand cap across panel / PATCH / snapshot restore (50,000), long legacy rules stay restorable", () => {
  const FIELDS: Array<[string, (s: string) => Record<string, unknown>]> = [
    ["cell.a", (s) => ({ kind: "cell", op: "gt", a: s })],
    ["cell.b", (s) => ({ kind: "cell", op: "between", a: "1", b: s })],
    ["text_contains.text", (s) => ({ kind: "text_contains", text: s })],
  ];
  const withRule = (base: SheetTab[], rule: Record<string, unknown>, id = "cf_len") => {
    const next = structuredClone(base);
    next[0]!.conditionalFormats = [...(next[0]!.conditionalFormats ?? []), { id, range: "B1:B2", rule, style: { fill: "warn-soft" } } as never];
    return next;
  };
  async function aiRename(docId: string) {
    const res = invokeRegisteredTool(store, { tool: "sheet_apply_ops", botId: BOT, args: { docId, baseVersionId: store.vault?.getHead(docId)?.versionId ?? null, ops: [{ op: "rename_sheet", sheet: { id: "sh_a" }, title: "AI 改名" }] } });
    expect(res.ok, JSON.stringify(res)).toBe(true);
    expect(docOf(docId).sheets![0]!.title).toBe("AI 改名");
    return (res.data as { reviewDiff: { id: string } }).reviewDiff.id;
  }

  for (const [field, make] of FIELDS) {
    it(`${field} = 50,000 chars: PATCH saves → AI rename → whole revert 200, title and rule restored`, async () => {
      const { doc } = await aiReview();
      const base = docOf(doc.id).sheets!;
      const saved = await call("PATCH", `/api/docs/${doc.id}`, { sheetPatch: diffSheetWorkbook(base, withRule(base, make("7".repeat(50_000)))) });
      expect(saved.json.ok, saved.text.slice(0, 300)).toBe(true);
      const formats = JSON.stringify(docOf(doc.id).sheets![0]!.conditionalFormats);
      const reviewId = await aiRename(doc.id);
      const out = await call("POST", `/api/reviews/${reviewId}/resolve`, { action: "revert" });
      expect(out.status, out.text.slice(0, 300)).toBe(200);
      expect(docOf(doc.id).sheets![0]!.title).toBe("数据");
      expect(JSON.stringify(docOf(doc.id).sheets![0]!.conditionalFormats)).toBe(formats);
      expect(reviewOf(reviewId).status).toBe("reverted");
    });

    it(`${field} = 50,001 chars: PATCH and full-workbook save are refused (400, nothing written) — never saved-but-unrevertable`, async () => {
      const { doc } = await aiReview();
      const base = docOf(doc.id).sheets!;
      const before = { sheets: JSON.stringify(base), versions: versionCount(doc.id) };
      const next = withRule(base, make("7".repeat(50_001)));
      const viaPatch = await call("PATCH", `/api/docs/${doc.id}`, { sheetPatch: diffSheetWorkbook(base, next) });
      expect(viaPatch.status, viaPatch.text.slice(0, 300)).toBe(400);
      const { sheetWorkbookFingerprint } = await import("@3pace/shared");
      const viaFull = await call("PATCH", `/api/docs/${doc.id}`, { sheets: next, baseSheetsFingerprint: sheetWorkbookFingerprint(base) });
      expect(viaFull.status, viaFull.text.slice(0, 300)).toBe(400);
      const plainFull = await call("PATCH", `/api/docs/${doc.id}`, { sheets: next });
      expect(plainFull.status, plainFull.text.slice(0, 300)).toBe(400);
      expect({ sheets: JSON.stringify(docOf(doc.id).sheets), versions: versionCount(doc.id) }).toEqual(before);
      // the save → AI rename → whole revert chain stays consistent: nothing long was saved, the revert restores the title
      const reviewId = await aiRename(doc.id);
      const out = await call("POST", `/api/reviews/${reviewId}/resolve`, { action: "revert" });
      expect(out.status, out.text.slice(0, 300)).toBe(200);
      expect(docOf(doc.id).sheets![0]!.title).toBe("数据");
    });
  }

  it("an already-saved rule longer than the cap (legacy data): other edits on that tab still save, AI rename → whole revert 200 keeps it", async () => {
    await boot(false);
    const long = { id: "cf_legacy", range: "B1:B2", rule: { kind: "text_contains", text: "7".repeat(120_000) }, style: { fill: "warn-soft" } };
    const doc = handleAssetAndStudioMutations(store).createDoc({ title: "旧长规则", kind: "sheet", sheets: [{ ...tab([["项目", "值"], ["华东", "100"]]), conditionalFormats: [long] } as SheetTab] }).doc;
    // a cell edit and a tab-meta edit (column width) on the same tab: the untouched long rule rides along unchanged
    const base = docOf(doc.id).sheets!;
    const next = structuredClone(base);
    next[0]!.rows[1]![0] = { raw: "华南" };
    next[0]!.colWidths = { 0: 140 };
    const saved = await call("PATCH", `/api/docs/${doc.id}`, { sheetPatch: diffSheetWorkbook(base, next) });
    expect(saved.json.ok, saved.text.slice(0, 300)).toBe(true);
    expect(docOf(doc.id).sheets![0]!.colWidths).toEqual({ 0: 140 });
    // …but editing the long rule itself (still over the cap) is a new write and refused
    const edited = structuredClone(docOf(doc.id).sheets!);
    (edited[0]!.conditionalFormats![0]!.rule as { text: string }).text = "8".repeat(120_000);
    const refused = await call("PATCH", `/api/docs/${doc.id}`, { sheetPatch: diffSheetWorkbook(docOf(doc.id).sheets!, edited) });
    expect(refused.status).toBe(400);

    const reviewId = await aiRename(doc.id);
    const out = await call("POST", `/api/reviews/${reviewId}/resolve`, { action: "revert" });
    expect(out.status, out.text.slice(0, 300)).toBe(200);
    const tab0 = docOf(doc.id).sheets![0]!;
    expect(tab0.title).toBe("数据");
    expect(JSON.stringify(tab0.conditionalFormats)).toBe(JSON.stringify([long]));
    expect(tab0.rows[1]![0]!.raw).toBe("华南");
  });
});
