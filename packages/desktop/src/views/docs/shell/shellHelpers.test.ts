import { describe, expect, it } from "vitest";
import type { InlineDiffHunk, ReviewDiffItem } from "@3pace/shared";
import { countPendingHunks } from "../../../lib/docVaultApi.ts";
import { hunkLocationLabel } from "./InlineDiffGutter.tsx";
import { daysUntilPurge } from "./TrashPanel.tsx";
import { versionReasonLabel } from "./VersionsPopover.tsx";

const hunk = (id: string, status: InlineDiffHunk["status"], extra: Partial<InlineDiffHunk> = {}): InlineDiffHunk =>
  ({
    id,
    reviewId: "r1",
    status,
    oldStart: 1,
    oldLines: 1,
    newStart: 3,
    newLines: 2,
    before: "a",
    after: "b",
    anchor: { kind: "text" },
    ...extra,
  }) as InlineDiffHunk;

const review = (id: string, docId: string, status: ReviewDiffItem["status"], hunks: InlineDiffHunk[]): ReviewDiffItem =>
  ({ id, docId, status, hunks }) as unknown as ReviewDiffItem;

describe("countPendingHunks", () => {
  it("counts only pending hunks of open reviews for the given doc", () => {
    const reviews = [
      review("r1", "d1", "pending", [hunk("h1", "pending"), hunk("h2", "accepted")]),
      review("r2", "d1", "partial", [hunk("h3", "pending"), hunk("h4", "rejected")]),
      review("r3", "d1", "accepted", [hunk("h5", "pending")]),
      review("r4", "d2", "pending", [hunk("h6", "pending")]),
    ];
    expect(countPendingHunks(reviews, "d1")).toBe(2);
    expect(countPendingHunks(reviews, "d2")).toBe(1);
    expect(countPendingHunks(undefined, "d1")).toBe(0);
  });

  it("treats legacy reviews without hunks as zero", () => {
    expect(countPendingHunks([review("r1", "d1", "pending", undefined as unknown as InlineDiffHunk[])], "d1")).toBe(0);
  });
});

describe("daysUntilPurge", () => {
  const DAY = 24 * 60 * 60 * 1000;
  it("rounds up partial days and never goes negative", () => {
    expect(daysUntilPurge(1000 + 30 * DAY, 1000)).toBe(30);
    expect(daysUntilPurge(1000 + DAY / 2, 1000)).toBe(1);
    expect(daysUntilPurge(500, 1000)).toBe(0);
  });
});

describe("hunkLocationLabel", () => {
  it("renders line ranges and anchors", () => {
    expect(hunkLocationLabel(hunk("h", "pending"))).toBe("L3-4");
    expect(hunkLocationLabel(hunk("h", "pending", { newLines: 1 }))).toBe("L3");
    expect(hunkLocationLabel(hunk("h", "pending", { anchor: { kind: "cells", range: "B2:C4" } as InlineDiffHunk["anchor"] }))).toBe(
      "B2:C4",
    );
  });
});

describe("versionReasonLabel", () => {
  it("maps known reasons, AI tool reasons and falls back to 编辑", () => {
    expect(versionReasonLabel("pre_ai_checkpoint")).toBe("AI 修改前");
    expect(versionReasonLabel("tool:update_doc")).toBe("AI 编辑");
    expect(versionReasonLabel("doc_patch")).toBe("编辑");
  });
});
