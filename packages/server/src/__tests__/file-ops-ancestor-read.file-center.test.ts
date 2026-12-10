import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ThreePaceStore } from "../db.ts";
import { proposeFileOpsReview } from "../vault/file-ops-review.ts";
import { resolveVaultActor } from "../vault/doc-access.ts";

/**
 * Astra round 4 · Track 9 #4 — a move proposal discloses the source's and the target's full folder paths in the
 * review. Every folder that would be disclosed (source parent chain and target chain) must be readable by the
 * proposer; otherwise the item is rejected and no folder title leaks.
 */
let dir: string;
let store: ThreePaceStore;
beforeEach(() => {
  process.env.THREE_PACE_TEST_MODE = "1";
  process.env.THREE_PACE_DEMO_SEED = "0";
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "tp-fo-anc-"));
  store = new ThreePaceStore(dir);
  store.mutate("seed", (snap) => {
    snap.friends.push({ id: "fr_remote", name: "Remote", dmThreadId: "th_fr_remote", status: "online" } as never);
    const shared = { visibility: "shared", grants: [{ targetKind: "friend", targetId: "fr_remote", access: "write" }] };
    const priv = { visibility: "private", grants: [] };
    const base = { ownerId: snap.me.id, content: "", createdAt: 1, updatedAt: 1 };
    snap.docs.push(...([
      { ...base, ...priv, id: "fld_top_secret", kind: "folder", title: "顶层机密目录", parentId: null },
      { ...base, ...shared, id: "fld_sub", kind: "folder", title: "可读子目录", parentId: "fld_top_secret" },
      { ...base, ...shared, id: "doc_src", kind: "doc", title: "源文件", parentId: "fld_sub", content: "x" },
      { ...base, ...shared, id: "fld_dest_ok", kind: "folder", title: "可读目标", parentId: null },
      { ...base, ...priv, id: "fld_top_secret2", kind: "folder", title: "另一个机密目录", parentId: null },
      { ...base, ...shared, id: "fld_dest_under_secret", kind: "folder", title: "机密下的目标", parentId: "fld_top_secret2" },
      { ...base, ...shared, id: "doc_root", kind: "doc", title: "根下文件", parentId: null, content: "y" },
    ] as never[]));
  });
});
afterEach(() => {
  store.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

const remote = () => resolveVaultActor(store.getSnapshotReadOnly(), "fr_remote");

describe("file-ops proposal · every disclosed folder is read-checked", () => {
  it("source readable but an ancestor of its folder is not: no review item, no ancestor title", () => {
    const out = proposeFileOpsReview(store, { ops: [{ docId: "doc_src", newParentId: "fld_dest_ok" }], actor: remote() });
    expect(out.ok).toBe(true);
    const o = out as { review: unknown; rejected: Array<{ docId: string }> };
    expect(o.review).toBeNull();
    expect(o.rejected.map((r) => r.docId)).toEqual(["doc_src"]);
    expect(JSON.stringify(out)).not.toContain("顶层机密目录");
  });

  it("direct target readable but its ancestor is not: no review item, no ancestor title", () => {
    const out = proposeFileOpsReview(store, { ops: [{ docId: "doc_root", newParentId: "fld_dest_under_secret" }], actor: remote() });
    const o = out as { review: unknown; rejected: Array<{ docId: string }> };
    expect(o.review).toBeNull();
    expect(o.rejected.map((r) => r.docId)).toEqual(["doc_root"]);
    expect(JSON.stringify(out)).not.toContain("另一个机密目录");
  });

  it("fully readable chains still produce the move", () => {
    const out = proposeFileOpsReview(store, { ops: [{ docId: "doc_root", newParentId: "fld_dest_ok" }], actor: remote() });
    const o = out as { review: { fileOps?: Array<{ docId: string }> } | null };
    expect(o.review?.fileOps?.map((f) => f.docId)).toEqual(["doc_root"]);
  });

  it("a rename only (no path disclosed) under an unreadable ancestor is still allowed for a readable source", () => {
    const out = proposeFileOpsReview(store, { ops: [{ docId: "doc_src", newTitle: "源文件-改" }], actor: remote() });
    const o = out as { review: { fileOps?: Array<{ docId: string }> } | null };
    expect(o.review?.fileOps?.map((f) => f.docId)).toEqual(["doc_src"]);
    expect(JSON.stringify(out)).not.toContain("顶层机密目录");
  });
});
