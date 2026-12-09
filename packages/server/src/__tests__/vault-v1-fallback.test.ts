import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { handleAssetAndStudioMutations } from "../crud-studio.ts";
import { ThreePaceStore } from "../db.ts";
import { searchDocs } from "../vault/doc-vault-ops.ts";

/**
 * Track 0 round 3 #1: a v1 DB whose pre-v2 backup fails stays on v1. Nothing may touch v2-only tables
 * (doc_fts_state); search falls back to the in-memory scan; create / edit / trash / purge keep working.
 */
const tempDirs: string[] = [];
const stores: ThreePaceStore[] = [];
const all = () => true;

beforeEach(() => {
  process.env.THREE_PACE_TEST_MODE = "1";
  process.env.THREE_PACE_DEMO_SEED = "0";
});
afterEach(() => {
  for (const s of stores.splice(0)) s.close();
  for (const d of tempDirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

function makeV1Db(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tp-vault-v1fb-"));
  tempDirs.push(dir);
  const first = new ThreePaceStore(dir);
  handleAssetAndStudioMutations(first).createDoc({ title: "旧文档", kind: "doc", content: "统一托管引擎旧正文" });
  first.close();
  const db = new DatabaseSync(path.join(dir, "3pace.db"));
  db.exec(`
    DROP TRIGGER IF EXISTS trg_dv_immutable_v2;
    DROP TABLE IF EXISTS doc_fts_state;
    CREATE TRIGGER IF NOT EXISTS trg_dv_immutable BEFORE UPDATE OF body_sha, doc_id, seq, parent_id, created_at ON doc_versions
      BEGIN SELECT RAISE(ABORT, 'doc_versions is immutable'); END;
    PRAGMA user_version = 1;
  `);
  db.close();
  // Make the pre-v2 backup impossible.
  fs.rmSync(path.join(dir, "backups"), { recursive: true, force: true });
  fs.writeFileSync(path.join(dir, "backups"), "not a directory");
  return dir;
}

describe("v1 database whose v2 backup fails", () => {
  it("stays on v1, falls back to scan search, and create / edit / search / trash / purge all work", () => {
    const dir = makeV1Db();
    const store = new ThreePaceStore(dir);
    stores.push(store);
    expect(store.getSchemaVersion()).toBe(1);
    expect(store.vault!.ftsAvailable).toBe(false);

    const crud = handleAssetAndStudioMutations(store);
    const doc = crud.createDoc({ title: "新文档", kind: "doc", content: "降级路径新正文内容" }).doc;
    crud.patchDoc(doc.id, { content: "降级路径编辑后的正文" });
    expect(store.getSnapshot().docs.find((d) => d.id === doc.id)!.content).toBe("降级路径编辑后的正文");
    expect(store.vault!.listVersions(doc.id).length).toBeGreaterThanOrEqual(1);

    const res = searchDocs(store, "编辑后的正文", { canRead: all });
    expect(res.engine).toBe("scan");
    expect(res.hits.map((h) => h.docId)).toEqual([doc.id]);

    crud.deleteDoc(doc.id);
    expect(store.vault!.listTrash().map((t) => t.docId)).toContain(doc.id);
    expect(store.purgeTrashGroup(doc.id).purged).toEqual([doc.id]);
    expect(store.vault!.listTrash()).toEqual([]);

    const db = new DatabaseSync(path.join(dir, "3pace.db"));
    expect(db.prepare("SELECT name FROM sqlite_master WHERE name = 'doc_fts_state'").get()).toBeUndefined();
    db.close();
  });
});
