import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Bot, ReviewDiffItem } from "@3pace/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { handleAssetAndStudioMutations } from "../crud-studio.ts";
import { ThreePaceStore } from "../db.ts";
import { applyDocEdit, applySheetCenterAndOps } from "../tool-doc-ops.ts";
import { decideReviewHunk } from "../vault/review-hunks.ts";

/** Track 0 rework #5: accept and reject share one stale check over the whole doc, counting earlier rejects. */
const tempDirs: string[] = [];
const stores: ThreePaceStore[] = [];
const bot = { id: "bot_test", name: "Tester" } as Bot;
const BEFORE = "one\ntwo\nthree\nfour\nfive";
const AFTER = "ONE\ntwo\nthree\nfour\nFIVE";

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tp-hunks-stale-"));
  tempDirs.push(dir);
  const store = new ThreePaceStore(dir);
  stores.push(store);
  return { store, crud: handleAssetAndStudioMutations(store) };
}
beforeEach(() => {
  process.env.THREE_PACE_TEST_MODE = "1";
  process.env.THREE_PACE_DEMO_SEED = "0";
});
afterEach(() => {
  for (const s of stores.splice(0)) s.close();
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function aiEdit(store: ThreePaceStore, docId: string, content: string): ReviewDiffItem {
  return store.mutate("tool:doc_edit", (snap, helpers) =>
    applyDocEdit(snap, snap.docs.find((d) => d.id === docId)!, bot, "thread_x", { content }, helpers),
  );
}
const reviewOf = (store: ThreePaceStore, id: string) => store.getSnapshot().reviewDiffs.find((r) => r.id === id)!;
const docOf = (store: ThreePaceStore, id: string) => store.getSnapshot().docs.find((d) => d.id === id)!;

describe("text hunks", () => {
  it("accept returns 409 when the doc changed after the AI write, and records nothing", () => {
    const { store, crud } = setup();
    const doc = crud.createDoc({ title: "Spec", kind: "doc", content: BEFORE }).doc;
    const review = aiEdit(store, doc.id, AFTER);
    crud.patchDoc(doc.id, { content: `${AFTER}\nhuman line` });
    expect(decideReviewHunk(store, review.id, review.hunks![0]!.id, "accept")).toMatchObject({ ok: false, code: "DIFF_STALE", status: 409 });
    expect(reviewOf(store, review.id).hunks![0]!.status).toBe("pending");
  });

  it("multi-step: reject → reject restores the base; a human edit between steps makes the next step stale", () => {
    const { store, crud } = setup();
    const doc = crud.createDoc({ title: "Spec", kind: "doc", content: BEFORE }).doc;
    const review = aiEdit(store, doc.id, AFTER);
    expect(decideReviewHunk(store, review.id, review.hunks![1]!.id, "reject").ok).toBe(true);
    expect(docOf(store, doc.id).content).toBe("ONE\ntwo\nthree\nfour\nfive");
    // the earlier reject is counted: accepting hunk 0 is NOT stale
    expect(decideReviewHunk(store, review.id, review.hunks![0]!.id, "accept").ok).toBe(true);
    expect(reviewOf(store, review.id).status).toBe("partial");

    const doc2 = crud.createDoc({ title: "Spec2", kind: "doc", content: BEFORE }).doc;
    const r2 = aiEdit(store, doc2.id, AFTER);
    expect(decideReviewHunk(store, r2.id, r2.hunks![0]!.id, "reject").ok).toBe(true);
    crud.patchDoc(doc2.id, { content: "one\ntwo\nthree (edited)\nfour\nFIVE" });
    expect(decideReviewHunk(store, r2.id, r2.hunks![1]!.id, "reject")).toMatchObject({ code: "DIFF_STALE", status: 409 });
    expect(decideReviewHunk(store, r2.id, r2.hunks![1]!.id, "accept")).toMatchObject({ code: "DIFF_STALE", status: 409 });
    expect(docOf(store, doc2.id).content).toBe("one\ntwo\nthree (edited)\nfour\nFIVE");
  });
});

describe("cell hunks", () => {
  function sheetReview() {
    const { store, crud } = setup();
    const sheet = crud.createDoc({ title: "Ledger", kind: "sheet" }).doc;
    store.mutate("doc_patched", (snap) => {
      snap.docs.find((d) => d.id === sheet.id)!.sheets = [
        { id: "s1", title: "S", frozenRows: 0, frozenCols: 0, colWidths: {}, rows: [[{ raw: "a" }, { raw: "b" }], [{ raw: "c" }, { raw: "d" }]] },
      ];
    });
    const review = store.mutate("tool:sheet_ops", (snap, helpers) =>
      applySheetCenterAndOps(snap, helpers, {
        doc: snap.docs.find((d) => d.id === sheet.id)!,
        bot,
        threadId: "thread_x",
        cellUpdates: [
          { row: 0, col: 1, raw: "B!" },
          { row: 1, col: 0, raw: "C!" },
        ],
      }),
    );
    const editCell = (row: number, col: number, raw: string) =>
      store.mutate("doc_patched", (snap) => {
        snap.docs.find((d) => d.id === sheet.id)!.sheets![0]!.rows[row]![col] = { raw };
      });
    return { store, sheet, review, editCell };
  }
  const rows = (store: ThreePaceStore, id: string) => docOf(store, id).sheets![0]!.rows.map((r) => r.map((c) => c.raw));

  it("reject → reject counts the earlier revert and restores both cells", () => {
    const { store, sheet, review } = sheetReview();
    expect(decideReviewHunk(store, review.id, review.hunks![0]!.id, "reject").ok).toBe(true);
    expect(decideReviewHunk(store, review.id, review.hunks![1]!.id, "reject").ok).toBe(true);
    expect(rows(store, sheet.id)).toEqual([["a", "b"], ["c", "d"]]);
    expect(reviewOf(store, review.id).status).toBe("reverted");
  });

  it("reject returns 409 when ANOTHER cell was edited after the AI write", () => {
    const { store, sheet, review, editCell } = sheetReview();
    editCell(1, 1, "human");
    expect(decideReviewHunk(store, review.id, review.hunks![0]!.id, "reject")).toMatchObject({ code: "DIFF_STALE", status: 409 });
    expect(rows(store, sheet.id)).toEqual([["a", "B!"], ["C!", "human"]]);
    expect(reviewOf(store, review.id).hunks![0]!.status).toBe("pending");
  });

  it("accept returns 409 when the sheet changed after the AI write", () => {
    const { store, review, editCell } = sheetReview();
    editCell(0, 0, "human");
    expect(decideReviewHunk(store, review.id, review.hunks![1]!.id, "accept")).toMatchObject({ code: "DIFF_STALE", status: 409 });
    expect(reviewOf(store, review.id).hunks![1]!.status).toBe("pending");
  });

  it("adding a sheet tab after the AI write makes both decisions stale", () => {
    const { store, sheet, review } = sheetReview();
    store.mutate("doc_patched", (snap) => {
      snap.docs.find((d) => d.id === sheet.id)!.sheets!.push({ id: "s2", title: "新表", frozenRows: 0, frozenCols: 0, colWidths: {}, rows: [] });
    });
    expect(decideReviewHunk(store, review.id, review.hunks![0]!.id, "reject")).toMatchObject({ code: "DIFF_STALE", status: 409 });
    expect(decideReviewHunk(store, review.id, review.hunks![0]!.id, "accept")).toMatchObject({ code: "DIFF_STALE", status: 409 });
  });

  it("renaming a tab or changing a cell format is a change too", () => {
    const a = sheetReview();
    a.store.mutate("doc_patched", (snap) => {
      snap.docs.find((d) => d.id === a.sheet.id)!.sheets![0]!.title = "改名";
    });
    expect(decideReviewHunk(a.store, a.review.id, a.review.hunks![0]!.id, "reject")).toMatchObject({ code: "DIFF_STALE" });

    const b = sheetReview();
    b.store.mutate("doc_patched", (snap) => {
      const cell = snap.docs.find((d) => d.id === b.sheet.id)!.sheets![0]!.rows[1]![1]!;
      cell.bold = true;
    });
    expect(decideReviewHunk(b.store, b.review.id, b.review.hunks![1]!.id, "accept")).toMatchObject({ code: "DIFF_STALE" });

    const c = sheetReview();
    c.store.mutate("doc_patched", (snap) => {
      snap.docs.find((d) => d.id === c.sheet.id)!.sheets![0]!.colWidths = { 0: 240 };
    });
    expect(decideReviewHunk(c.store, c.review.id, c.review.hunks![0]!.id, "reject")).toMatchObject({ code: "DIFF_STALE" });
  });

  it("consecutive rejects keep matching their own previous writes (no false 409)", () => {
    const { store, sheet, review } = sheetReview();
    expect(decideReviewHunk(store, review.id, review.hunks![1]!.id, "reject").ok).toBe(true);
    expect(decideReviewHunk(store, review.id, review.hunks![0]!.id, "accept").ok).toBe(true);
    expect(rows(store, sheet.id)).toEqual([["a", "B!"], ["c", "d"]]);
    expect(reviewOf(store, review.id).status).toBe("partial");
  });
});

describe("after-version that the review points to is missing or corrupt", () => {
  function corruptAfterObject(store: ThreePaceStore, docId: string, versionId: string) {
    const sha = store.vault!.getVersionMeta(docId, versionId)!.bodySha;
    const file = path.join(store.dataDir, "objects", "sha256", sha.slice(0, 2), sha);
    expect(fs.existsSync(file)).toBe(true);
    fs.writeFileSync(file, "garbage that no longer hashes to its name");
  }

  for (const decision of ["accept", "reject"] as const) {
    it(`${decision}: corrupt object → structured OBJECT_CORRUPT, doc and review untouched (no partial fallback)`, () => {
      const { store, crud } = setup();
      const doc = crud.createDoc({ title: "Spec", kind: "doc", content: BEFORE }).doc;
      const review = aiEdit(store, doc.id, AFTER);
      corruptAfterObject(store, doc.id, review.afterVersionId!);
      const res = decideReviewHunk(store, review.id, review.hunks![0]!.id, decision);
      expect(res).toMatchObject({ ok: false, code: "OBJECT_CORRUPT" });
      expect(docOf(store, doc.id).content).toBe(AFTER);
      expect(reviewOf(store, review.id).hunks!.map((h) => h.status)).toEqual(["pending", "pending"]);
    });

    it(`${decision}: version row gone → structured VERSION_NOT_FOUND, nothing written`, () => {
      const { store, crud } = setup();
      const doc = crud.createDoc({ title: "Spec", kind: "doc", content: BEFORE }).doc;
      const review = aiEdit(store, doc.id, AFTER);
      store.vault!["db"].prepare("DELETE FROM doc_versions WHERE id = ?").run(review.afterVersionId!);
      const res = decideReviewHunk(store, review.id, review.hunks![1]!.id, decision);
      expect(res).toMatchObject({ ok: false, code: "VERSION_NOT_FOUND" });
      expect(docOf(store, doc.id).content).toBe(AFTER);
      expect(reviewOf(store, review.id).hunks!.map((h) => h.status)).toEqual(["pending", "pending"]);
    });
  }

  it("a sheet review whose after-version is corrupt does not fall back to the target-cell check", () => {
    const { store, crud } = setup();
    const sheet = crud.createDoc({ title: "Ledger", kind: "sheet" }).doc;
    store.mutate("doc_patched", (snap) => {
      snap.docs.find((d) => d.id === sheet.id)!.sheets = [
        { id: "s1", title: "S", frozenRows: 0, frozenCols: 0, colWidths: {}, rows: [[{ raw: "a" }, { raw: "b" }]] },
      ];
    });
    const review = store.mutate("tool:sheet_ops", (snap, helpers) =>
      applySheetCenterAndOps(snap, helpers, { doc: snap.docs.find((d) => d.id === sheet.id)!, bot, threadId: "t", cellUpdates: [{ row: 0, col: 1, raw: "B!" }] }),
    );
    corruptAfterObject(store, sheet.id, review.afterVersionId!);
    expect(decideReviewHunk(store, review.id, review.hunks![0]!.id, "reject")).toMatchObject({ ok: false, code: "OBJECT_CORRUPT" });
    expect(docOf(store, sheet.id).sheets![0]!.rows[0]![1]!.raw).toBe("B!");
  });
});

