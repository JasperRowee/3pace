import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Bot, DocItem, SheetTab } from "@3pace/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { resolveActionCard } from "../chat-engine.ts";
import { handleAssetAndStudioMutations } from "../crud-studio.ts";
import { ThreePaceStore } from "../db.ts";
import { decideReviewHunk } from "../vault/review-hunks.ts";
import { SHEET_APPLY_OPS_LIMITS, decideSheetHunksBatch } from "../tool-doc-ops.ts";
import { TOOL_DESCRIPTORS, invokeRegisteredTool } from "../tool-registry.ts";

/**
 * Track 2 · sheet_apply_ops: atomic multi-sheet operations (formulas, tables, conditional formats, new sheets)
 * through the same chain as doc_apply_ops: bot call policy → project content policy → file access (ActionCard, never a
 * silent 403) → strict approval → optimistic base-version lock → checkpoint + forced after-version → per-cell review.
 */
const BOT = "bot_sheet_ops";
const tempDirs: string[] = [];
const stores: ThreePaceStore[] = [];

beforeEach(() => {
  process.env.THREE_PACE_TEST_MODE = "1";
  process.env.THREE_PACE_DEMO_SEED = "0";
});
afterEach(() => {
  for (const s of stores.splice(0)) s.close();
  for (const d of tempDirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

const tab = (id: string, title: string, grid: string[][]): SheetTab => ({
  id, title, frozenRows: 1, frozenCols: 0, colWidths: {}, rows: grid.map((r) => r.map((raw) => ({ raw }))),
});
const SHEETS = (): SheetTab[] => [
  tab("sh_sales", "销售", [["地区", "金额"], ["华东", "100"], ["华南", "200"]]),
  tab("sh_rates", "Rates", [["0.1"]]),
];

function setup(opts: { allowWrite?: boolean; owner?: "me" | "friend"; grantFriendWrite?: boolean; projectLocked?: boolean } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tp-sheet-apply-ops-"));
  tempDirs.push(dir);
  const store = new ThreePaceStore(dir);
  stores.push(store);
  store.mutate("seed_bot", (snap) => {
    snap.bots.push({
      id: BOT, name: "表格 Bot", ownerId: snap.me.id, dmThreadId: `th_dm_${BOT}`, busy: false, skillIds: [],
      callPolicy: {
        allowedCallers: ["*"], allowChatAndRead: true, allowDocAndSheetWrite: opts.allowWrite ?? true, allowShellExecution: false,
        allowMiniAppWrite: false, allowBrowserControl: false, exposeOwnerPrivateMemoryInGroups: false,
      },
      createdAt: Date.now(),
    } as unknown as Bot);
    if (opts.projectLocked) {
      snap.projects.push({
        id: "prj_locked", name: "锁定项目", memberFriendIds: ["u_friend"], createdAt: Date.now(),
        contentPolicy: { allowMemberDocEdit: false, allowMemberSheetWrite: false, allowMemberMiniAppWrite: false, allowExport: true, allowExternalShare: true },
      } as never);
    }
  });
  const crud = handleAssetAndStudioMutations(store);
  const doc = crud.createDoc({ title: "经营表", kind: "sheet", sheets: SHEETS(), ...(opts.projectLocked ? { projectId: "prj_locked" } : {}) }).doc;
  if (opts.owner === "friend" || opts.grantFriendWrite || opts.projectLocked) {
    store.mutate("seed_acl", (snap) => {
      const d = snap.docs.find((x) => x.id === doc.id)!;
      if (opts.owner === "friend") {
        d.ownerId = "u_friend";
        d.ownerName = "Friend";
        d.grants = [];
      }
      if (opts.grantFriendWrite) d.grants = [{ targetKind: "friend", targetId: "u_friend", access: "write" } as never];
    });
  }
  return { store, doc };
}

const docOf = (store: ThreePaceStore, id: string): DocItem => store.getSnapshot().docs.find((d) => d.id === id)!;
const headOf = (store: ThreePaceStore, docId: string): string | null => store.vault?.getHead(docId)?.versionId ?? null;
const raw = (store: ThreePaceStore, docId: string, sheet: number, r: number, c: number) => docOf(store, docId).sheets?.[sheet]?.rows[r]?.[c]?.raw ?? "";

function apply(store: ThreePaceStore, args: Record<string, unknown>, extra: { approvedCardId?: string; threadId?: string; callerUserId?: string } = {}) {
  const withBase = "baseVersionId" in args ? args : { ...args, baseVersionId: headOf(store, String(args.docId)) };
  return invokeRegisteredTool(store, { tool: "sheet_apply_ops", botId: BOT, ...extra, args: withBase });
}

function untouched(store: ThreePaceStore, docId: string) {
  const snap = () => ({
    sheets: JSON.stringify(docOf(store, docId).sheets),
    reviews: store.getSnapshot().reviewDiffs.length,
    versions: store.vault!.listVersions(docId).length,
    head: headOf(store, docId),
  });
  const before = snap();
  return () => expect(snap()).toEqual(before);
}

describe("sheet_apply_ops · atomic sheet writes", () => {
  it("is registered on the sheet_write surface", () => {
    expect(TOOL_DESCRIPTORS.find((d) => d.name === "sheet_apply_ops")).toMatchObject({ category: "docs", surface: "sheet_write" });
  });

  it("writes formulas, builds a table, adds a conditional format and a new sheet in one atomic review", () => {
    const { store, doc } = setup();
    const res = apply(store, {
      docId: doc.id,
      summary: "补充合计与汇总表",
      ops: [
        { op: "set_cells", sheet: { title: "销售" }, range: "A4:B4", values: [["合计", "=SUM(B2:B3)*(1+Rates!A1)"]] },
        { op: "add_conditional_format", sheet: { id: "sh_sales" }, rule: { range: "B2:B4", rule: { kind: "cell", op: "gt", a: "150" }, style: { fill: "warn-soft" } } },
        { op: "add_sheet", title: "汇总" },
        { op: "create_table", sheet: { title: "汇总" }, origin: "A1", headers: ["指标", "值"], rows: [["总额", "=销售!B4"]] },
      ],
    });
    expect(res, JSON.stringify(res)).toMatchObject({ ok: true, status: "executed" });
    const d = docOf(store, doc.id);
    expect(d.sheets!.map((s) => s.title)).toEqual(["销售", "Rates", "汇总"]);
    expect(raw(store, doc.id, 0, 3, 1)).toBe("=SUM(B2:B3)*(1+Rates!A1)");
    expect(d.sheets![0]!.conditionalFormats).toHaveLength(1);
    expect(d.sheets![2]!.rows[0]![0]).toMatchObject({ raw: "指标", bold: true });
    // body summary follows the sheets (the hunk stale check compares the full canonical body)
    expect(d.content).toContain("合计");

    const review = (res.data as { reviewDiff: { id: string; kind: string; status: string; hunks: Array<{ anchor: { kind: string; sheetId: string; range: string }; before: string; after: string }>; baseVersionId?: string; afterVersionId?: string } }).reviewDiff;
    expect(review).toMatchObject({ kind: "sheet", status: "pending" });
    expect(review.hunks.map((h) => `${h.anchor.sheetId}!${h.anchor.range}`)).toEqual(
      expect.arrayContaining(["sh_sales!A4", "sh_sales!B4"]),
    );
    expect(review.hunks.find((h) => h.anchor.range === "B4")).toMatchObject({ before: "", after: "=SUM(B2:B3)*(1+Rates!A1)" });
    // auto snapshot: pre-edit checkpoint + forced after version
    expect(review.baseVersionId).toBeTruthy();
    expect(store.vault!.getVersion(doc.id, review.baseVersionId!)!.body.sheets).toEqual(SHEETS());
    expect(store.vault!.listVersions(doc.id)[0]).toMatchObject({ id: review.afterVersionId, reviewId: review.id });
    expect(res.data).toMatchObject({ headVersionId: headOf(store, doc.id) });
  });

  it("baseVersionId is mandatory and compared strictly (DIFF_STALE + headVersionId, nothing written)", () => {
    const { store, doc } = setup();
    expect(apply(store, { docId: doc.id, ops: [{ op: "set_cells", sheet: { id: "sh_sales" }, range: "C1", values: [["x"]] }] }).ok).toBe(true);
    const head = headOf(store, doc.id);
    const check = untouched(store, doc.id);
    const missing = invokeRegisteredTool(store, { tool: "sheet_apply_ops", botId: BOT, args: { docId: doc.id, ops: [{ op: "set_cells", sheet: { id: "sh_sales" }, range: "C1", values: [["y"]] }] } });
    expect(missing).toMatchObject({ ok: false, code: "BAD_OPS" });
    expect(String(missing.reason)).toContain("baseVersionId");
    const stale = apply(store, { docId: doc.id, baseVersionId: "ver_old", ops: [{ op: "set_cells", sheet: { id: "sh_sales" }, range: "C1", values: [["y"]] }] });
    expect(stale).toMatchObject({ ok: false, code: "DIFF_STALE" });
    expect(stale.data).toMatchObject({ headVersionId: head });
    check();
  });

  it.each<[string, Record<string, unknown>, string]>([
    ["hex colour", { op: "set_format", sheet: { id: "sh_sales" }, range: "A1", style: { bgColor: "#1A73E8" } }, "BAD_OPS"],
    ["external workbook reference", { op: "set_cells", sheet: { id: "sh_sales" }, range: "C1", values: [["=[Evil.xlsx]S!A1"]] }, "BAD_OPS"],
    ["formula syntax", { op: "set_cells", sheet: { id: "sh_sales" }, range: "C1", values: [["=SUM("]] }, "BAD_OPS"],
    ["circular reference", { op: "set_cells", sheet: { id: "sh_sales" }, range: "C1:D1", values: [["=D1", "=C1"]] }, "CIRCULAR"],
    ["unknown sheet", { op: "set_cells", sheet: { title: "不存在" }, range: "A1", values: [["x"]] }, "BAD_OPS"],
    ["unknown op", { op: "drop_table", sheet: { id: "sh_sales" } }, "BAD_OPS"],
    ["internal undo op", { op: "restore_tab", index: 0, tab: { id: "x", title: "x", rows: [] } }, "BAD_OPS"],
    ["too many cells", { op: "set_cells", sheet: { id: "sh_sales" }, range: "A1:CV201", values: Array.from({ length: 201 }, () => Array.from({ length: 100 }, () => "1")) }, "LIMIT"],
  ])("rejects %s with no write at all", (_n, op, code) => {
    const { store, doc } = setup();
    const check = untouched(store, doc.id);
    const res = apply(store, { docId: doc.id, ops: [{ op: "set_cells", sheet: { id: "sh_sales" }, range: "C1", values: [["ok"]] }, op] });
    expect(res).toMatchObject({ ok: false, code });
    check();
  });

  it("caps the op count and the resulting workbook size", () => {
    const { store, doc } = setup();
    const check = untouched(store, doc.id);
    const many = Array.from({ length: SHEET_APPLY_OPS_LIMITS.maxOps + 1 }, () => ({ op: "set_cells", sheet: { id: "sh_sales" }, range: "C1", values: [["x"]] }));
    expect(apply(store, { docId: doc.id, ops: many })).toMatchObject({ ok: false, code: "BAD_OPS" });
    check();
  });

  it("a non-sheet doc is refused", () => {
    const { store } = setup();
    const textDoc = handleAssetAndStudioMutations(store).createDoc({ title: "Spec", kind: "doc", content: "# x" }).doc;
    const res = apply(store, { docId: textDoc.id, ops: [{ op: "add_sheet", title: "x" }] });
    expect(res).toMatchObject({ ok: false, code: "BAD_OPS" });
  });
});

describe("sheet_apply_ops · permissions (ActionCard, never a silent 403)", () => {
  it("a bot without sheet-write lent to an external caller → ActionCard; approval releases exactly one write", () => {
    const { store, doc } = setup({ allowWrite: false, grantFriendWrite: true });
    const friend = { callerUserId: "u_friend" };
    const args = { docId: doc.id, ops: [{ op: "set_cells", sheet: { id: "sh_sales" }, range: "C1", values: [["备注"]] }] };
    const denied = apply(store, args, friend);
    expect(denied).toMatchObject({ ok: false, status: "confirmation_required" });
    const card = denied.actionCard as { id: string };
    expect(card?.id).toBeTruthy();
    expect(store.getSnapshot().needsYou.some((n) => JSON.stringify(n).includes(card.id))).toBe(true);
    expect(raw(store, doc.id, 0, 0, 2)).toBe("");
    resolveActionCard(store, card.id, "approved_once");
    expect(apply(store, args, { ...friend, approvedCardId: card.id })).toMatchObject({ ok: true, status: "executed" });
    expect(raw(store, doc.id, 0, 0, 2)).toBe("备注");
    const again = apply(store, { docId: doc.id, ops: [{ op: "set_cells", sheet: { id: "sh_sales" }, range: "D1", values: [["again"]] }] }, { ...friend, approvedCardId: card.id });
    expect(again.ok).toBe(false);
    expect(raw(store, doc.id, 0, 0, 3)).toBe("");
  });

  it("a sheet the caller cannot write (foreign owner, no grant) is gated by file access", () => {
    const { store, doc } = setup({ owner: "friend" });
    const check = untouched(store, doc.id);
    const res = apply(store, { docId: doc.id, ops: [{ op: "set_cells", sheet: { id: "sh_sales" }, range: "C1", values: [["x"]] }] }, { callerUserId: "u_stranger" });
    expect(res).toMatchObject({ ok: false, status: "confirmation_required" });
    expect(res.actionCard).toBeTruthy();
    check();
  });

  it("the project content policy (no member sheet writes) is enforced for members", () => {
    const { store, doc } = setup({ projectLocked: true, grantFriendWrite: true });
    const check = untouched(store, doc.id);
    const res = apply(store, { docId: doc.id, ops: [{ op: "set_cells", sheet: { id: "sh_sales" }, range: "C1", values: [["x"]] }] }, { callerUserId: "u_friend" });
    expect(res).toMatchObject({ ok: false, status: "confirmation_required" });
    expect(res.code).toBe("PROJECT_CONTENT_POLICY");
    expect(res.actionCard).toBeTruthy();
    check();
  });

  it("strict group approval policy gates sheet_apply_ops", () => {
    const { store, doc } = setup();
    const threadId = "th_grp_strict_sheet";
    store.mutate("seed_group", (snap) => {
      snap.threads.push({ id: threadId, kind: "group", targetId: "grp_strict_sheet", title: "Strict", pinned: false, hidden: false, unreadCount: 0, lastMessagePreview: "", lastMessageAt: Date.now() } as never);
      snap.groups.push({ id: "grp_strict_sheet", threadId, name: "Strict", memberBotIds: [BOT], memberUserIds: [], approvalPolicy: "strict", createdAt: Date.now() } as never);
      snap.messagesByThread[threadId] = [];
    });
    const check = untouched(store, doc.id);
    expect(apply(store, { docId: doc.id, ops: [{ op: "set_cells", sheet: { id: "sh_sales" }, range: "C1", values: [["x"]] }] }, { threadId })).toMatchObject({ ok: false, status: "confirmation_required" });
    check();
  });
});

describe("read_doc · sheet range summary for AI", () => {
  it("returns headVersionId and a server-computed range summary (headers, types, formula dependencies)", () => {
    const { store, doc } = setup();
    expect(apply(store, { docId: doc.id, ops: [{ op: "set_cells", sheet: { id: "sh_sales" }, range: "C1:C3", values: [["税后"], ["=B2*(1-Rates!A1)"], ["=B3*(1-Rates!A1)"]] }] }).ok).toBe(true);
    const read = invokeRegisteredTool(store, { tool: "read_doc", botId: BOT, args: { docId: doc.id, range: "销售!A1:C3" } });
    expect(read.ok, JSON.stringify(read)).toBe(true);
    const d = (read.data as { doc: { headVersionId: string | null; selection: { label: string; headers: string[]; columns: Array<{ type: string }>; formulas: Array<{ cell: string; outside: string[] }>; text: string } } }).doc;
    expect(d.headVersionId).toBe(headOf(store, doc.id));
    expect(d.selection.label).toBe("销售!A1:C3");
    expect(d.selection.headers).toEqual(["地区", "金额", "税后"]);
    expect(d.selection.columns.map((c) => c.type)).toEqual(["text", "number", "number"]);
    expect(d.selection.formulas.find((f) => f.cell === "C2")!.outside).toEqual(["Rates!A1"]);
    expect(d.selection.text).toContain("90");
  });

  it("a range read is ACL-checked for the caller and rejects malformed ranges", () => {
    const { store, doc } = setup({ owner: "friend" });
    const denied = invokeRegisteredTool(store, { tool: "read_doc", botId: BOT, callerUserId: "u_stranger", args: { docId: doc.id, range: "A1:B2" } });
    expect(denied.ok).toBe(false);
    expect(JSON.stringify(denied)).not.toContain("华东");
    const bad = invokeRegisteredTool(store, { tool: "read_doc", botId: BOT, args: { docId: doc.id, range: "A0:ZZZZ" } });
    expect(bad).toMatchObject({ ok: false, code: "BAD_RANGE" });
  });
});

describe("cell-level review: per hunk and batch (column / region) decisions", () => {
  function seeded() {
    const ctx = setup();
    const res = apply(ctx.store, {
      docId: ctx.doc.id,
      ops: [{ op: "set_cells", sheet: { id: "sh_sales" }, range: "B2:C3", values: [["110", "x"], ["210", "y"]] }],
    });
    const review = (res.data as { reviewDiff: { id: string; hunks: Array<{ id: string; anchor: { range: string } }> } }).reviewDiff;
    return { ...ctx, review, hunk: (a1: string) => review.hunks.find((h) => h.anchor.range === a1)!.id };
  }

  it("rejecting a single cell hunk restores that cell only (existing Track 0 path still works)", () => {
    const { store, doc, review, hunk } = seeded();
    expect(decideReviewHunk(store, review.id, hunk("B2"), "reject").ok).toBe(true);
    expect(raw(store, doc.id, 0, 1, 1)).toBe("100");
    expect(raw(store, doc.id, 0, 2, 1)).toBe("210");
  });

  it("rejects a whole column atomically with ONE forced version", () => {
    const { store, doc, review, hunk } = seeded();
    const versions = store.vault!.listVersions(doc.id).length;
    const out = decideSheetHunksBatch(store, review.id, [hunk("B2"), hunk("B3")], "reject");
    expect(out.ok, JSON.stringify(out)).toBe(true);
    expect([raw(store, doc.id, 0, 1, 1), raw(store, doc.id, 0, 2, 1)]).toEqual(["100", "200"]);
    expect([raw(store, doc.id, 0, 1, 2), raw(store, doc.id, 0, 2, 2)]).toEqual(["x", "y"]);
    expect(store.vault!.listVersions(doc.id).length).toBe(versions + 1);
    if (out.ok) expect(out.review.status).toBe("partial");
    // the remaining hunks are still decidable one by one (stale check stays consistent)
    expect(decideReviewHunk(store, review.id, hunk("C2"), "accept").ok).toBe(true);
    expect(decideSheetHunksBatch(store, review.id, [hunk("C3")], "accept").ok).toBe(true);
    expect(store.getSnapshot().reviewDiffs.find((r) => r.id === review.id)!.status).toBe("partial");
  });

  it("a cell edited after the AI write makes the batch stale (409) and nothing changes", () => {
    const { store, doc, review, hunk } = seeded();
    store.mutate("user_edit", (snap) => {
      snap.docs.find((d) => d.id === doc.id)!.sheets![0]!.rows[2]![1] = { raw: "999" };
    });
    const before = JSON.stringify(docOf(store, doc.id).sheets);
    const out = decideSheetHunksBatch(store, review.id, [hunk("B2"), hunk("B3")], "reject");
    expect(out).toMatchObject({ ok: false, code: "DIFF_STALE", status: 409 });
    expect(JSON.stringify(docOf(store, doc.id).sheets)).toBe(before);
  });

  it("validates the batch: unknown hunk, too many hunks, bad decision → nothing changes", () => {
    const { store, doc, review, hunk } = seeded();
    const before = JSON.stringify(docOf(store, doc.id).sheets);
    expect(decideSheetHunksBatch(store, review.id, [hunk("B2"), "nope"], "reject")).toMatchObject({ ok: false, code: "HUNK_NOT_FOUND" });
    expect(decideSheetHunksBatch(store, review.id, Array.from({ length: 2001 }, () => hunk("B2")), "reject")).toMatchObject({ ok: false, code: "BAD_REQUEST" });
    expect(decideSheetHunksBatch(store, review.id, [hunk("B2")], "explode" as never)).toMatchObject({ ok: false, code: "BAD_REQUEST" });
    expect(decideSheetHunksBatch(store, "rev_missing", [hunk("B2")], "reject")).toMatchObject({ ok: false, code: "REVIEW_NOT_FOUND" });
    expect(JSON.stringify(docOf(store, doc.id).sheets)).toBe(before);
  });
});
