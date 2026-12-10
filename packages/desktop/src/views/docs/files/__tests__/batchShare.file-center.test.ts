import type { DocItem, FileAccessGrant } from "@3pace/shared";
import { describe, expect, it, vi } from "vitest";
import { applyBatchShare, upsertGrant } from "../batchShare";

const g = (targetId: string, access: FileAccessGrant["access"] = "viewer"): FileAccessGrant => ({
  id: `g_${targetId}`, targetKind: "friend", targetId, targetName: targetId, access,
});

describe("batch share", () => {
  it("upserts a grant by target without duplicating or dropping others", () => {
    const next = upsertGrant([g("a"), g("b")], { kind: "friend", id: "b", name: "B" }, "maintainer");
    expect(next.map((x) => [x.targetId, x.access])).toEqual([["a", "viewer"], ["b", "maintainer"]]);
    expect(next[1]!.id).toBe("g_b");
    const added = upsertGrant([g("a")], { kind: "project", id: "p1", name: "P" }, "viewer");
    expect(added).toHaveLength(2);
    expect(added[1]).toMatchObject({ targetKind: "project", targetId: "p1", targetName: "P", access: "viewer" });
    expect(added[1]!.id).toMatch(/^grant_/);
  });

  it("applies sequentially, keeps going on failure, and reports approval-needed docs", async () => {
    const docs = [
      { id: "d1", title: "一", grants: [g("x")] },
      { id: "d2", title: "二", grants: [] },
      { id: "d3", title: "三", grants: [] },
    ] as unknown as DocItem[];
    const share = vi.fn(async (docId: string, _payload: { visibility: string; accessGrants: FileAccessGrant[] }) =>
      docId === "d2" ? { ok: false, error: "FORBIDDEN_NEEDS_APPROVAL" } : { ok: true });
    const res = await applyBatchShare(docs, { kind: "friend", id: "f1", name: "Mia" }, "viewer", share);
    expect(share.mock.calls.map((c) => c[0])).toEqual(["d1", "d2", "d3"]);
    expect(share.mock.calls[0]![1].visibility).toBe("shared");
    expect(share.mock.calls[0]![1].accessGrants.map((x: FileAccessGrant) => x.targetId)).toEqual(["x", "f1"]);
    expect(res).toEqual({ ok: ["d1", "d3"], failed: [{ docId: "d2", title: "二", error: "FORBIDDEN_NEEDS_APPROVAL" }] });
  });
});
