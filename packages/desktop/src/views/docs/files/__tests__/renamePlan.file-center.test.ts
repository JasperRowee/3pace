import { describe, expect, it, vi } from "vitest";
import type { ReviewDiffItem } from "@3pace/shared";
import { buildTidyRenamePlan, decideFileOpItems, pendingFileOpItems } from "../renamePlan";
import type { FileRow } from "../vfs";

const row = (docId: string, name: string, updatedAt = Date.UTC(2026, 11, 9)): FileRow => ({
  id: `doc:${docId}`, source: "doc", name, isFolder: false, previewKind: "text", ext: "", updatedAt, sizeBytes: 1, docId,
});

describe("rename plan", () => {
  it("tidies names deterministically: whitespace, copy suffixes, date prefix, dedupe", () => {
    const plan = buildTidyRenamePlan([row("a", "  报价单   副本 "), row("b", "报价单 (1)"), row("c", "2026-12-01 周报")], {
      datePrefix: true,
      timeZone: "UTC",
    });
    expect(plan.map((p) => [p.docId, p.after])).toEqual([
      ["a", "2026-12-09 报价单"],
      ["b", "2026-12-09 报价单 (2)"],
    ]);
  });

  it("collects pending file_ops hunks for the selected docs (newest review wins, one item per doc)", () => {
    const review = (id: string, createdAt: number, docIds: string[], status: "pending" | "accepted" = "pending"): ReviewDiffItem => ({
      id, threadId: "t", docId: null, targetTitle: "", kind: "file_ops", botId: "b", botName: "Bot", summary: "", additions: 0, deletions: 0,
      beforeText: "", afterText: "", status, createdAt,
      hunks: docIds.map((d, i) => ({ id: `${id}:${i}`, index: i, anchor: { kind: "file", relativePath: d }, op: "replace", before: `${d}-old`, after: `${d}-${id}`, oldStart: 0, oldLines: 0, newStart: 0, newLines: 0, status: "pending" })),
      fileOps: docIds.map((d, i) => ({ hunkId: `${id}:${i}`, docId: d, op: "rename", beforeTitle: `${d}-old`, afterTitle: `${d}-${id}`, beforeParentId: null, afterParentId: null })),
    });
    const items = pendingFileOpItems(
      [review("old", 1, ["a", "b"]), review("new", 2, ["a"]), review("done", 3, ["b"], "accepted"), { ...review("doc", 4, ["a"]), kind: "doc" }],
      [row("a", "a"), row("b", "b")],
    );
    expect(items.map((i) => [i.docId, i.reviewId, i.after])).toEqual([
      ["a", "new", "a-new"],
      ["b", "old", "b-old"],
    ]);
  });

  it("decides every item on the server: accept checked, reject unchecked, failures reported", async () => {
    const decide = vi.fn(async (_r: string, h: string) => ({ ok: h !== "r:1" }));
    const items = ["a", "b", "c"].map((d, i) => ({ reviewId: "r", hunkId: `r:${i}`, docId: d, before: d, after: d.toUpperCase(), botName: "B" }));
    const res = await decideFileOpItems(items, new Set(["a", "b"]), decide);
    expect(decide.mock.calls).toEqual([["r", "r:0", "accept"], ["r", "r:1", "accept"], ["r", "r:2", "reject"]]);
    expect(res).toEqual({ applied: ["a"], failed: ["b"], skipped: ["c"] });
  });
});
