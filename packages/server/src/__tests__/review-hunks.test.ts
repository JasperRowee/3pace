import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Bot, ReviewDiffItem } from "@3pace/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { resolveReviewDiff } from "../chat-engine.ts";
import { handleAssetAndStudioMutations } from "../crud-studio.ts";
import { ThreePaceStore } from "../db.ts";
import { startThreePaceServer, type RunningThreePaceServer } from "../index.ts";
import { applyDocEdit, applySheetCenterAndOps } from "../tool-doc-ops.ts";
import { decideReviewHunk } from "../vault/review-hunks.ts";

const tempDirs: string[] = [];
const stores: ThreePaceStore[] = [];
const servers: RunningThreePaceServer[] = [];
function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tp-vault-hunks-"));
  tempDirs.push(dir);
  return dir;
}
function setup() {
  const store = new ThreePaceStore(makeTempDir());
  stores.push(store);
  return { store, crud: handleAssetAndStudioMutations(store) };
}
const bot = { id: "bot_test", name: "Tester" } as Bot;
const BEFORE = "one\ntwo\nthree\nfour\nfive";
const AFTER = "ONE\ntwo\nthree\nfour\nFIVE";

beforeEach(() => {
  process.env.THREE_PACE_TEST_MODE = "1";
  process.env.THREE_PACE_DEMO_SEED = "0";
});
afterEach(async () => {
  for (const srv of servers.splice(0)) await srv.close();
  for (const s of stores.splice(0)) s.close();
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function aiEdit(store: ThreePaceStore, docId: string, content: string): ReviewDiffItem {
  return store.mutate("tool:doc_edit", (snap, helpers) => {
    const doc = snap.docs.find((d) => d.id === docId)!;
    return applyDocEdit(snap, doc, bot, "thread_x", { content }, helpers);
  });
}

describe("Unified AI diff — per-hunk review", () => {
  it("doc_edit records hunks plus base/after versions", () => {
    const { store, crud } = setup();
    const doc = crud.createDoc({ title: "Spec", kind: "doc", content: BEFORE }).doc;
    const review = aiEdit(store, doc.id, AFTER);
    expect(review.hunks).toHaveLength(2);
    expect(review.hunks!.map((h) => h.id)).toEqual([`${review.id}:0`, `${review.id}:1`]);
    expect(review.baseVersionId).toBeTruthy();
    expect(review.afterVersionId).toBeTruthy();
    const versions = store.vault!.listVersions(doc.id);
    expect(versions[0]).toMatchObject({ id: review.afterVersionId, reviewId: review.id, actor: { kind: "bot", id: "bot_test" } });
    expect(store.vault!.getVersion(doc.id, review.baseVersionId!)!.body.content).toBe(BEFORE);
  });

  it("rejecting one hunk reverts only that region and marks the review partial", () => {
    const { store, crud } = setup();
    const doc = crud.createDoc({ title: "Spec", kind: "doc", content: BEFORE }).doc;
    const review = aiEdit(store, doc.id, AFTER);
    const res = decideReviewHunk(store, review.id, review.hunks![0]!.id, "reject");
    expect(res.ok).toBe(true);
    expect(store.getSnapshot().docs.find((d) => d.id === doc.id)!.content).toBe("one\ntwo\nthree\nfour\nFIVE");
    const stored = store.getSnapshot().reviewDiffs.find((r) => r.id === review.id)!;
    expect(stored.status).toBe("partial");
    expect(stored.hunks![0]!.status).toBe("rejected");
    expect(store.vault!.listVersions(doc.id)[0]).toMatchObject({ reason: "review_hunk_reject", reviewId: review.id });

    expect(decideReviewHunk(store, review.id, review.hunks![1]!.id, "accept").ok).toBe(true);
    expect(store.getSnapshot().reviewDiffs.find((r) => r.id === review.id)!.status).toBe("partial");
  });

  it("summarises to accepted / reverted when every hunk is decided the same way", () => {
    const { store, crud } = setup();
    const a = crud.createDoc({ title: "A", kind: "doc", content: BEFORE }).doc;
    const ra = aiEdit(store, a.id, AFTER);
    for (const h of ra.hunks!) decideReviewHunk(store, ra.id, h.id, "accept");
    expect(store.getSnapshot().reviewDiffs.find((r) => r.id === ra.id)!.status).toBe("accepted");

    const b = crud.createDoc({ title: "B", kind: "doc", content: BEFORE }).doc;
    const rb = aiEdit(store, b.id, AFTER);
    for (const h of rb.hunks!) decideReviewHunk(store, rb.id, h.id, "reject");
    expect(store.getSnapshot().reviewDiffs.find((r) => r.id === rb.id)!.status).toBe("reverted");
    expect(store.getSnapshot().docs.find((d) => d.id === b.id)!.content).toBe(BEFORE);
  });

  it("returns DIFF_STALE when the doc changed after the AI write", () => {
    const { store, crud } = setup();
    const doc = crud.createDoc({ title: "Spec", kind: "doc", content: BEFORE }).doc;
    const review = aiEdit(store, doc.id, AFTER);
    crud.patchDoc(doc.id, { content: `${AFTER}\nhuman line` });
    const res = decideReviewHunk(store, review.id, review.hunks![0]!.id, "reject");
    expect(res).toMatchObject({ ok: false, code: "DIFF_STALE", status: 409 });
    expect(store.getSnapshot().docs.find((d) => d.id === doc.id)!.content).toBe(`${AFTER}\nhuman line`);
  });

  it("keeps legacy whole-review revert semantics", () => {
    const { store, crud } = setup();
    const doc = crud.createDoc({ title: "Spec", kind: "doc", content: BEFORE }).doc;
    const review = aiEdit(store, doc.id, AFTER);
    resolveReviewDiff(store, review.id, "revert");
    const stored = store.getSnapshot().reviewDiffs.find((r) => r.id === review.id)!;
    expect(stored.status).toBe("reverted");
    expect(stored.hunks!.every((h) => h.status === "rejected")).toBe(true);
    expect(store.getSnapshot().docs.find((d) => d.id === doc.id)!.content).toBe(BEFORE);
  });

  it("sheet_ops produces cell hunks that can be rejected individually", () => {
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
    expect(review.hunks!.map((h) => h.anchor)).toEqual([
      { kind: "cells", sheetId: "s1", range: "B1" },
      { kind: "cells", sheetId: "s1", range: "A2" },
    ]);
    expect(decideReviewHunk(store, review.id, review.hunks![1]!.id, "reject").ok).toBe(true);
    const rows = store.getSnapshot().docs.find((d) => d.id === sheet.id)!.sheets![0]!.rows;
    expect(rows[0]![1]!.raw).toBe("B!");
    expect(rows[1]![0]!.raw).toBe("c");
  });

  it("serves POST /api/reviews/:reviewId/hunks/:hunkId", async () => {
    const srv = await startThreePaceServer({ host: "127.0.0.1", port: 0, dataDir: makeTempDir() });
    servers.push(srv);
    const crud = handleAssetAndStudioMutations(srv.store);
    const doc = crud.createDoc({ title: "Spec", kind: "doc", content: BEFORE }).doc;
    const review = aiEdit(srv.store, doc.id, AFTER);
    const url = `http://127.0.0.1:${srv.port}/api/reviews/${review.id}/hunks/${encodeURIComponent(review.hunks![0]!.id)}`;
    const bad = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ decision: "maybe" }) });
    expect(bad.status).toBe(400);
    const ok = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ decision: "reject" }) });
    expect(ok.status).toBe(200);
    expect((await ok.json()).review.status).toBe("partial");
  });
});
