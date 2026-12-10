// @vitest-environment happy-dom
import type { ReviewDiffItem } from "@3pace/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RenameReviewPanel } from "../RenameReviewPanel";

const app = vi.hoisted(() => ({
  sendMessage: vi.fn(async () => true),
  setDocsAiPanelOpen: vi.fn(),
  setCapsuleDetached: vi.fn(),
  setDocsSelectionLabel: vi.fn(),
  docsAiThreadId: "th_ai",
  snapshot: { reviewDiffs: [] as ReviewDiffItem[], bots: [{ dmThreadId: "th_ai" }] },
}));
const vault = vi.hoisted(() => ({
  listVersions: vi.fn(async () => ({ ok: true, versions: [{ id: "v_r" }] })),
  decideHunk: vi.fn(async (_r: string, _h: string, _d: string) => ({ ok: true, review: {} }) as { ok: boolean; code?: string; error?: string }),
}));
const fc = vi.hoisted(() => ({ proposeFileOps: vi.fn() }));
vi.mock("../../../../state/AppStateContext.tsx", () => ({ useAppState: () => app }));
vi.mock("../../../../lib/docVaultApi.ts", () => ({ docVaultApi: vault, docVaultApiDefault: vault }));
vi.mock("../../../../lib/docVaultApi", () => ({ docVaultApi: vault }));
vi.mock("../fileCenterApi", async (orig) => ({ ...(await orig<typeof import("../fileCenterApi")>()), proposeFileOps: fc.proposeFileOps }));
import type { FileRow } from "../vfs";
import { click, flush, mount, type Mounted } from "./harness";

const row = (docId: string, name: string): FileRow => ({
  id: `doc:${docId}`, source: "doc", name, isFolder: false, previewKind: "text", ext: "", updatedAt: Date.UTC(2026, 11, 9), sizeBytes: 1, docId,
});

function fileOpsReview(id: string, ops: Array<[string, string, string]>, botName = "整理 Bot"): ReviewDiffItem {
  return {
    id, threadId: "th_ai", docId: null, targetTitle: `${ops.length} 个文件`, kind: "file_ops", botId: "bot_t", botName,
    summary: "", additions: ops.length, deletions: ops.length, beforeText: "", afterText: "", status: "pending", createdAt: 1,
    hunks: ops.map(([, before, after], i) => ({
      id: `${id}:${i}`, index: i, anchor: { kind: "file", relativePath: before }, op: "replace", before, after,
      oldStart: 0, oldLines: 0, newStart: 0, newLines: 0, status: "pending",
    })),
    fileOps: ops.map(([docId, before, after], i) => ({
      hunkId: `${id}:${i}`, docId, op: "rename", beforeTitle: before, afterTitle: after, beforeParentId: null, afterParentId: null,
    })),
  };
}

let m: Mounted | null = null;
beforeEach(() => {
  vault.decideHunk.mockClear();
  fc.proposeFileOps.mockReset();
  app.snapshot.reviewDiffs = [];
});
afterEach(() => {
  m?.unmount();
  m = null;
});

describe("RenameReviewPanel · Track 0 review state", () => {
  it("has no paste-JSON path", () => {
    m = mount(<RenameReviewPanel rows={[row("a", "旧A")]} onDone={() => {}} />);
    expect(document.querySelector("textarea")).toBeNull();
    expect(document.querySelector("[data-action=load-ai-plan]")).toBeNull();
  });

  it("applies the tidy plan by proposing a file_ops review and accepting each checked hunk server-side", async () => {
    fc.proposeFileOps.mockImplementation(async (ops: Array<{ docId: string; newTitle: string }>) => ({
      ok: true,
      review: fileOpsReview("rev_t", ops.map((o) => [o.docId, o.docId === "a" ? "报价单 副本" : "周报 (1)", o.newTitle])),
      rejected: [],
    }));
    const onDone = vi.fn();
    m = mount(<RenameReviewPanel rows={[row("a", "报价单 副本"), row("b", "周报 (1)"), row("c", "干净")]} onDone={onDone} />);
    expect(Array.from(document.querySelectorAll("[data-rename-item]")).map((e) => e.getAttribute("data-rename-item"))).toEqual(["a", "b"]);
    click(document.querySelector('[data-rename-item="b"] input[type=checkbox]')!);
    click(document.querySelector("[data-action=apply-rename]")!);
    await flush(6);
    expect(fc.proposeFileOps).toHaveBeenCalledWith([{ docId: "a", newTitle: "报价单" }], expect.anything());
    expect(vault.decideHunk.mock.calls).toEqual([["rev_t", "rev_t:0", "accept"]]);
    expect(onDone).toHaveBeenCalledWith({ applied: ["a"], failed: [], skipped: ["b"] });
  });

  it("reviews an AI file_ops proposal from the live review state: accepts checked, rejects unchecked, reports stale", async () => {
    app.snapshot.reviewDiffs = [fileOpsReview("rev_ai", [["a", "旧A", "2026 合同 A"], ["b", "旧B", "2026 合同 B"], ["zz", "别处", "无关"]])];
    vault.decideHunk.mockImplementation(async (_r, h) =>
      h === "rev_ai:1" ? { ok: false, code: "DIFF_STALE", error: "已被修改" } : { ok: true, review: {} },
    );
    const onDone = vi.fn();
    m = mount(<RenameReviewPanel rows={[row("a", "旧A"), row("b", "旧B"), row("c", "旧C")]} onDone={onDone} />);
    expect(document.querySelector("[data-review-source]")?.textContent).toContain("整理 Bot");
    const items = Array.from(document.querySelectorAll("[data-rename-item]")).map((e) => e.getAttribute("data-rename-item"));
    expect(items).toEqual(["a", "b"]);
    click(document.querySelector("[data-action=apply-rename]")!);
    await flush(6);
    expect(fc.proposeFileOps).not.toHaveBeenCalled();
    expect(vault.decideHunk.mock.calls.map((c) => c.slice(1))).toEqual([
      ["rev_ai:0", "accept"],
      ["rev_ai:1", "accept"],
    ]);
    expect(onDone).toHaveBeenCalledWith({ applied: ["a"], failed: ["b"], skipped: [] });
  });

  it("rejecting an AI item records the decision in the review instead of silently skipping it", async () => {
    app.snapshot.reviewDiffs = [fileOpsReview("rev_ai", [["a", "旧A", "新A"], ["b", "旧B", "新B"]])];
    const onDone = vi.fn();
    m = mount(<RenameReviewPanel rows={[row("a", "旧A"), row("b", "旧B")]} onDone={onDone} />);
    click(document.querySelector('[data-rename-item="b"] input[type=checkbox]')!);
    click(document.querySelector("[data-action=apply-rename]")!);
    await flush(6);
    expect(vault.decideHunk.mock.calls.map((c) => c.slice(1))).toEqual([
      ["rev_ai:0", "accept"],
      ["rev_ai:1", "reject"],
    ]);
    expect(onDone).toHaveBeenCalledWith({ applied: ["a"], failed: [], skipped: ["b"] });
  });

  it("asks AI through the structured capsule channel and points it at propose_file_ops", async () => {
    app.sendMessage.mockClear();
    m = mount(<RenameReviewPanel rows={[row("a", "报价单 副本"), row("b", "周报 (1)")]} onDone={vi.fn()} />);
    click(document.querySelector("[data-action=ask-ai-rename]")!);
    await flush(6);
    expect(app.sendMessage).toHaveBeenCalledTimes(1);
    const [, text, opts] = app.sendMessage.mock.calls[0] as unknown as [
      string,
      string,
      { contextCapsule: { targetId: string }; contextCapsules: Array<{ baseVersionId: string | null }> },
    ];
    expect(text).toContain("propose_file_ops");
    expect(opts.contextCapsules[0]!.baseVersionId).toBe("v_r");
    expect(text).not.toContain("报价单");
    expect(opts.contextCapsule.targetId).toBe("a");
  });
});
