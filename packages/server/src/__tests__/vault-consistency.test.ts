import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { handleAssetAndStudioMutations } from "../crud-studio.ts";
import { ThreePaceStore } from "../db.ts";
import { restoreDocVersion } from "../vault/doc-vault-ops.ts";
import { VAULT_SCHEMA_VERSION } from "../vault/schema-v1.ts";

/** Track 0 rework #2: hot body, version rows, FTS and SSE commit or roll back together; history is immutable. */
const tempDirs: string[] = [];
const stores: ThreePaceStore[] = [];
function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tp-vault-consist-"));
  tempDirs.push(dir);
  return dir;
}
function open(dir: string) {
  const store = new ThreePaceStore(dir);
  stores.push(store);
  return { store, crud: handleAssetAndStudioMutations(store) };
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
      // already closed
    }
  }
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe("hot/cold write atomicity", () => {
  it("a failing cold-object plan rolls back the whole save (body, review, events)", () => {
    const { store, crud } = open(tempDir());
    const doc = crud.createDoc({ title: "Spec", kind: "doc", content: "safe" }).doc;
    const events: string[] = [];
    store.subscribe((ev) => events.push(ev.type));
    vi.spyOn(store.vault!.objects, "put").mockImplementationOnce(() => {
      throw new Error("disk full");
    });
    expect(() =>
      store.mutate("tool:doc_edit", (snap) => {
        snap.docs.find((d) => d.id === doc.id)!.content = "AI wrote this";
        snap.reviewDiffs.unshift({ id: "rev_x", docId: doc.id, status: "pending" } as never);
      }),
    ).toThrow(/disk full/);
    expect(store.getSnapshot().docs.find((d) => d.id === doc.id)!.content).toBe("safe");
    expect(store.getSnapshot().reviewDiffs.some((r) => r.id === "rev_x")).toBe(false);
    expect(store.vault!.listVersions(doc.id)).toHaveLength(1);
    expect(events).not.toContain("doc_changed");

    // The next save self-heals and versions normally.
    store.mutate("tool:doc_edit", (snap) => {
      snap.docs.find((d) => d.id === doc.id)!.content = "AI wrote this";
    });
    expect(store.vault!.listVersions(doc.id)).toHaveLength(2);
    expect(store.vault!.getHead(doc.id)!.versionId).toBe(store.vault!.listVersions(doc.id)[0]!.id);
  });
});

describe("explicit restore always creates a new version", () => {
  it("restoring a version whose body equals the current head still appends a new head", () => {
    const { store, crud } = open(tempDir());
    const doc = crud.createDoc({ title: "Spec", kind: "doc", content: "same" }).doc;
    const first = store.vault!.listVersions(doc.id)[0]!;
    const res = restoreDocVersion(store, doc.id, first.id, { kind: "person", id: "u_me" });
    expect(res.ok).toBe(true);
    const versions = store.vault!.listVersions(doc.id);
    expect(versions).toHaveLength(2);
    expect(versions[0]!.reason).toBe("doc_version_restored");
    expect(versions[0]!.parentId).toBe(first.id);
    expect(versions[0]!.bodySha).toBe(first.bodySha);
    expect(res.ok && res.headVersionId).toBe(versions[0]!.id);
  });
});

describe("doc_versions rows are immutable except pinned / label", () => {
  function expectImmutable(dbPath: string, vid: string) {
    const db = new DatabaseSync(dbPath);
    try {
      for (const col of ["title", "kind", "reason", "actor_kind", "actor_id", "review_id", "size_raw", "body_sha", "seq", "parent_id", "created_at", "doc_id"]) {
        const value = col === "actor_kind" ? "'bot'" : col === "size_raw" || col === "seq" || col === "created_at" ? "999" : "'tampered'";
        expect(() => db.prepare(`UPDATE doc_versions SET ${col} = ${value} WHERE id = ?`).run(vid), col).toThrow(/immutable/);
      }
      db.prepare("UPDATE doc_versions SET pinned = 1, label = 'kept' WHERE id = ?").run(vid);
      const row = db.prepare("SELECT pinned, label, title FROM doc_versions WHERE id = ?").get(vid) as { pinned: number; label: string; title: string };
      expect(row).toMatchObject({ pinned: 1, label: "kept", title: "Spec" });
    } finally {
      db.close();
    }
  }

  it("fresh databases get the column-complete trigger", () => {
    const dir = tempDir();
    const { store, crud } = open(dir);
    const doc = crud.createDoc({ title: "Spec", kind: "doc", content: "v1" }).doc;
    const vid = store.vault!.listVersions(doc.id)[0]!.id;
    expect(store.getSchemaVersion()).toBe(VAULT_SCHEMA_VERSION);
    expectImmutable(path.join(dir, "3pace.db"), vid);
  });

  it("v1 databases (old body_sha-only trigger) are migrated with a backup first", () => {
    const dir = tempDir();
    const first = open(dir);
    const doc = first.crud.createDoc({ title: "Spec", kind: "doc", content: "v1" }).doc;
    const vid = first.store.vault!.listVersions(doc.id)[0]!.id;
    first.store.close();
    stores.splice(stores.indexOf(first.store), 1);

    // Downgrade the schema to what the first Track 0 build shipped.
    const db = new DatabaseSync(path.join(dir, "3pace.db"));
    db.exec(`
      DROP TRIGGER IF EXISTS trg_dv_immutable_v2;
      DROP TABLE IF EXISTS doc_fts_state;
      CREATE TRIGGER IF NOT EXISTS trg_dv_immutable BEFORE UPDATE OF body_sha, doc_id, seq, parent_id, created_at ON doc_versions
        BEGIN SELECT RAISE(ABORT, 'doc_versions is immutable'); END;
      PRAGMA user_version = 1;
    `);
    expect(() => db.prepare("UPDATE doc_versions SET title = 'old trigger lets this through' WHERE id = ?").run(vid)).not.toThrow();
    db.prepare("UPDATE doc_versions SET title = 'Spec' WHERE id = ?").run(vid);
    db.close();

    const second = open(dir);
    expect(second.store.getSchemaVersion()).toBe(VAULT_SCHEMA_VERSION);
    const backups = fs.readdirSync(path.join(dir, "backups")).filter((f) => f.startsWith("3pace.pre-v2-"));
    expect(backups).toHaveLength(1);
    expectImmutable(path.join(dir, "3pace.db"), vid);
  });
});
