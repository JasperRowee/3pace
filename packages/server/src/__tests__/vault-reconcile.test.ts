import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { handleAssetAndStudioMutations } from "../crud-studio.ts";
import { ThreePaceStore } from "../db.ts";
import { searchDocs } from "../vault/doc-vault-ops.ts";

/**
 * Track 0 rework #4: on reopen the vault reconciles itself with what is actually stored —
 * bodies written by an older build get a version, and the FTS index is rebuilt where it is stale or missing.
 */
const tempDirs: string[] = [];
const stores: ThreePaceStore[] = [];
const all = () => true;
function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tp-vault-reconcile-"));
  tempDirs.push(dir);
  return dir;
}
function open(dir: string) {
  const store = new ThreePaceStore(dir);
  stores.push(store);
  return { store, crud: handleAssetAndStudioMutations(store) };
}
function closeStore(store: ThreePaceStore) {
  store.close();
  stores.splice(stores.indexOf(store), 1);
}
/** Writes like a pre-Track-0 build would: straight into entities, no vault rows. */
function legacyWrite(dir: string, docId: string, content: string) {
  const db = new DatabaseSync(path.join(dir, "3pace.db"));
  const row = db.prepare("SELECT data_json FROM entities WHERE collection = 'docs' AND id = ?").get(docId) as { data_json: string };
  const doc = JSON.parse(row.data_json);
  doc.content = content;
  db.prepare("UPDATE entities SET data_json = ? WHERE collection = 'docs' AND id = ?").run(JSON.stringify(doc), docId);
  db.close();
}

beforeEach(() => {
  process.env.THREE_PACE_TEST_MODE = "1";
  process.env.THREE_PACE_DEMO_SEED = "0";
});
afterEach(() => {
  for (const s of stores.splice(0)) s.close();
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe("vault reconcile on reopen", () => {
  it("versions and re-indexes a body an older build changed behind the vault's back", () => {
    const dir = tempDir();
    const first = open(dir);
    const doc = first.crud.createDoc({ title: "Spec", kind: "doc", content: "旧版正文内容" }).doc;
    closeStore(first.store);

    legacyWrite(dir, doc.id, "外部写入的新正文内容");
    const { store } = open(dir);
    const out = store.reconcileVault();
    expect(out.versioned).toEqual([doc.id]);
    const versions = store.vault!.listVersions(doc.id);
    expect(versions[0]!.reason).toBe("reconcile_external");
    expect(versions[0]!.actor.kind).toBe("system");
    expect(store.vault!.getVersion(doc.id, versions[0]!.id)!.body.content).toBe("外部写入的新正文内容");
    expect(searchDocs(store, "新正文内容", { canRead: all }).hits.map((h) => h.docId)).toEqual([doc.id]);
    expect(searchDocs(store, "旧版正文", { canRead: all }).hits).toEqual([]);
    // idempotent
    expect(store.reconcileVault()).toMatchObject({ versioned: [], reindexed: [] });
  });

  it("rebuilds the whole FTS index when it was unavailable or lost", () => {
    const dir = tempDir();
    const first = open(dir);
    const a = first.crud.createDoc({ title: "A", kind: "doc", content: "统一托管引擎甲" }).doc;
    const b = first.crud.createDoc({ title: "B", kind: "doc", content: "统一托管引擎乙" }).doc;
    closeStore(first.store);

    const db = new DatabaseSync(path.join(dir, "3pace.db"));
    db.exec("DELETE FROM doc_fts; DELETE FROM doc_fts_state;");
    db.close();

    const { store } = open(dir);
    expect(searchDocs(store, "统一托管", { canRead: all }).hits).toEqual([]);
    const out = store.reconcileVault();
    expect(out.reindexed.sort()).toEqual([a.id, b.id].sort());
    expect(searchDocs(store, "统一托管", { canRead: all }).hits.map((h) => h.docId).sort()).toEqual([a.id, b.id].sort());
  });

  it("drops FTS rows for docs that are no longer live", () => {
    const dir = tempDir();
    const first = open(dir);
    first.crud.createDoc({ title: "keep", kind: "doc", content: "保留的段落内容" });
    closeStore(first.store);
    const db = new DatabaseSync(path.join(dir, "3pace.db"));
    db.prepare("INSERT INTO doc_fts (doc_id, kind, title, body) VALUES ('doc_ghost', 'doc', 'ghost', '幽灵段落内容')").run();
    db.close();
    const { store } = open(dir);
    expect(store.reconcileVault().removed).toEqual(["doc_ghost"]);
    expect(searchDocs(store, "幽灵段落", { canRead: all }).hits).toEqual([]);
  });

  it("runs automatically after boot maintenance", async () => {
    const dir = tempDir();
    const first = open(dir);
    const doc = first.crud.createDoc({ title: "Spec", kind: "doc", content: "启动前正文" }).doc;
    closeStore(first.store);
    legacyWrite(dir, doc.id, "启动后自动对齐的正文");
    const { store } = open(dir);
    await new Promise((r) => setTimeout(r, 50));
    expect(store.vault!.listVersions(doc.id)[0]!.reason).toBe("reconcile_external");
  });
});
