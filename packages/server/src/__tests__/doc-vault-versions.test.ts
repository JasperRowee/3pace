import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { handleAssetAndStudioMutations } from "../crud-studio.ts";
import { ThreePaceStore } from "../db.ts";
import { restoreDocVersion } from "../vault/doc-vault-ops.ts";
import { shouldSnapshot } from "../vault/doc-vault.ts";

const tempDirs: string[] = [];
const stores: ThreePaceStore[] = [];
function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tp-vault-ver-"));
  tempDirs.push(dir);
  const store = new ThreePaceStore(dir);
  stores.push(store);
  return { dir, store, crud: handleAssetAndStudioMutations(store) };
}

beforeEach(() => {
  process.env.THREE_PACE_TEST_MODE = "1";
  process.env.THREE_PACE_DEMO_SEED = "0";
});

afterEach(() => {
  vi.restoreAllMocks();
  for (const s of stores.splice(0)) {
    try {
      s.close();
    } catch {
      // ignore
    }
  }
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe("shouldSnapshot (pure policy)", () => {
  const head = { bodySha: "a", actorKind: "person" as const, actorId: "u1", createdAt: 1_000 };
  it("always snapshots without a head and never when the body is unchanged", () => {
    expect(shouldSnapshot(null, "a", { actorKind: "person", actorId: "u1" }, "doc_patched", 1_000)).toBe(true);
    expect(shouldSnapshot(head, "a", { actorKind: "bot", force: true }, "tool:doc_edit", 1_000)).toBe(false);
  });
  it("snapshots on forced reasons, actor change, or the 5 minute window", () => {
    expect(shouldSnapshot(head, "b", { actorKind: "person", actorId: "u1" }, "doc_patched", 2_000)).toBe(false);
    expect(shouldSnapshot(head, "b", { actorKind: "person", actorId: "u1" }, "review_revert", 2_000)).toBe(true);
    expect(shouldSnapshot(head, "b", { actorKind: "bot", actorId: "b1" }, "doc_patched", 2_000)).toBe(true);
    expect(shouldSnapshot(head, "b", { actorKind: "person", actorId: "u1" }, "doc_patched", 1_000 + 5 * 60_000 + 1)).toBe(true);
  });
});

describe("DocVault version recording", () => {
  it("records seq=1 on doc_created and coalesces same-actor autosaves within 5 minutes", () => {
    const { store, crud } = setup();
    const t0 = Date.now();
    const nowSpy = vi.spyOn(Date, "now").mockReturnValue(t0);
    const doc = crud.createDoc({ title: "Spec", kind: "doc", content: "v1" }).doc;
    const v = store.vault!.listVersions(doc.id);
    expect(v).toHaveLength(1);
    expect(v[0]).toMatchObject({ seq: 1, reason: "doc_created", actor: { kind: "person" }, parentId: null });

    nowSpy.mockReturnValue(t0 + 60_000);
    crud.patchDoc(doc.id, { content: "v2" });
    nowSpy.mockReturnValue(t0 + 120_000);
    crud.patchDoc(doc.id, { content: "v3" });
    expect(store.vault!.listVersions(doc.id)).toHaveLength(1);

    nowSpy.mockReturnValue(t0 + 6 * 60_000);
    crud.patchDoc(doc.id, { content: "v4" });
    const after = store.vault!.listVersions(doc.id);
    expect(after).toHaveLength(2);
    expect(after[0]).toMatchObject({ seq: 2, parentId: v[0]!.id });
    expect(store.vault!.getVersion(doc.id, after[0]!.id)!.body.content).toBe("v4");
  });

  it("always versions bot tool edits and ignores position-only changes", () => {
    const { store, crud } = setup();
    const doc = crud.createDoc({ title: "Spec", kind: "doc", content: "v1" }).doc;
    store.mutate("tool:doc_edit", (snap) => {
      snap.docs.find((d) => d.id === doc.id)!.content = "bot edit";
    });
    const versions = store.vault!.listVersions(doc.id);
    expect(versions).toHaveLength(2);
    expect(versions[0]!.actor.kind).toBe("bot");

    crud.createDoc({ title: "Other", kind: "doc", content: "x" });
    store.mutate("reorder_docs_test", (snap) => {
      snap.docs.reverse();
    });
    expect(store.vault!.listVersions(doc.id)).toHaveLength(2);
  });

  it("keeps versions immutable at the SQL level", () => {
    const { dir, store, crud } = setup();
    const doc = crud.createDoc({ title: "Spec", kind: "doc", content: "v1" }).doc;
    const vid = store.vault!.listVersions(doc.id)[0]!.id;
    const db = new DatabaseSync(path.join(dir, "3pace.db"));
    try {
      expect(() => db.prepare("UPDATE doc_versions SET body_sha = 'x' WHERE id = ?").run(vid)).toThrow(/immutable/);
      db.prepare("UPDATE doc_versions SET pinned = 1 WHERE id = ?").run(vid);
    } finally {
      db.close();
    }
  });

  it("restore creates a new head without rewriting history and checkpoints unsaved work", () => {
    const { store, crud } = setup();
    const t0 = Date.now();
    const nowSpy = vi.spyOn(Date, "now").mockReturnValue(t0);
    const doc = crud.createDoc({ title: "Spec", kind: "doc", content: "original" }).doc;
    const first = store.vault!.listVersions(doc.id)[0]!;
    nowSpy.mockReturnValue(t0 + 1_000);
    crud.patchDoc(doc.id, { content: "unsaved edit within window" });
    expect(store.vault!.listVersions(doc.id)).toHaveLength(1);

    const res = restoreDocVersion(store, doc.id, first.id, { kind: "person", id: "u_me" });
    expect(res.ok).toBe(true);
    const versions = store.vault!.listVersions(doc.id);
    expect(versions.map((v) => v.reason)).toEqual(["doc_version_restored", "pre_restore_checkpoint", "doc_created"]);
    expect(versions[0]!.parentId).toBe(versions[1]!.id);
    expect(store.vault!.getVersion(doc.id, versions[1]!.id)!.body.content).toBe("unsaved edit within window");
    expect(store.getSnapshot().docs.find((d) => d.id === doc.id)!.content).toBe("original");
    expect(store.vault!.getVersion(doc.id, first.id)!.body.content).toBe("original");
  });

  it("retention prunes only unpinned person autosaves beyond the cap", () => {
    const { store, crud } = setup();
    store.vault!.setRetentionLimit(4);
    const doc = crud.createDoc({ title: "Spec", kind: "doc", content: "c0" }).doc;
    store.mutate("tool:doc_edit", (snap) => {
      snap.docs.find((d) => d.id === doc.id)!.content = "bot";
    });
    for (let i = 1; i <= 6; i += 1) {
      store.mutate("doc_patched", (snap, helpers) => {
        helpers.setVersionMeta({ actorKind: "person", actorId: "u_me", force: true }, doc.id);
        snap.docs.find((d) => d.id === doc.id)!.content = `person ${i}`;
      });
    }
    const versions = store.vault!.listVersions(doc.id);
    expect(versions).toHaveLength(4);
    expect(versions.map((v) => v.reason)).toContain("tool:doc_edit");
    expect(versions[0]!.seq).toBe(8);
  });

  it("rolls back version rows together with the entity write", () => {
    const { dir, store, crud } = setup();
    const doc = crud.createDoc({ title: "Spec", kind: "doc", content: "safe" }).doc;
    const side = new DatabaseSync(path.join(dir, "3pace.db"));
    side.exec(
      "CREATE TRIGGER boom BEFORE INSERT ON entities WHEN NEW.data_json LIKE '%BOOM%' BEGIN SELECT RAISE(ABORT, 'boom'); END;",
    );
    side.close();
    expect(() =>
      store.mutate("tool:doc_edit", (snap) => {
        snap.docs.find((d) => d.id === doc.id)!.content = "BOOM";
      }),
    ).toThrow(/boom/);
    expect(store.vault!.listVersions(doc.id)).toHaveLength(1);
    expect(store.getSnapshot().docs.find((d) => d.id === doc.id)!.content).toBe("safe");
  });
});
