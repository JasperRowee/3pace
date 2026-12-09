import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { handleAssetAndStudioMutations } from "../crud-studio.ts";
import { ThreePaceStore } from "../db.ts";
import { VAULT_SCHEMA_VERSION } from "../vault/schema-v1.ts";

const tempDirs: string[] = [];
function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tp-vault-mig-"));
  tempDirs.push(dir);
  return dir;
}

beforeEach(() => {
  process.env.THREE_PACE_TEST_MODE = "1";
  process.env.THREE_PACE_DEMO_SEED = "0";
});

afterEach(() => {
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

type Rows = { entities: unknown[]; messages: unknown[]; kv: Map<string, string> };

function readLegacyRows(dbPath: string): Rows {
  const db = new DatabaseSync(dbPath);
  try {
    return {
      entities: db.prepare("SELECT collection, id, position, data_json FROM entities ORDER BY collection, id").all(),
      messages: db.prepare("SELECT id, thread_id, position, created_at, data_json FROM messages ORDER BY id").all(),
      kv: new Map(
        (db.prepare("SELECT key, value_json FROM kv_state").all() as Array<{ key: string; value_json: string }>).map((r) => [
          r.key,
          r.value_json,
        ]),
      ),
    };
  } finally {
    db.close();
  }
}

/** Builds a pre-Track-0 (v0) database: only the 5 legacy tables, user_version = 0. */
function buildLegacyV0Db(dir: string): { docIds: string[] } {
  const store = new ThreePaceStore(dir);
  const crud = handleAssetAndStudioMutations(store);
  const docIds = [
    crud.createDoc({ title: "需求文档", kind: "doc", content: "第一段\n第二段" }).doc.id,
    crud.createDoc({ title: "Ledger", kind: "sheet" }).doc.id,
    crud.createDoc({ title: "Board", kind: "board" }).doc.id,
  ];
  store.close();
  const db = new DatabaseSync(path.join(dir, "3pace.db"));
  db.exec(`
    DROP TABLE IF EXISTS doc_fts;
    DROP TABLE IF EXISTS doc_versions;
    DROP TABLE IF EXISTS doc_trash;
    DROP TABLE IF EXISTS doc_provenance;
    DROP TABLE IF EXISTS objects;
    DELETE FROM kv_state WHERE key LIKE 'vault_%' OR key = 'doc_event_seq';
    PRAGMA user_version = 0;
  `);
  db.close();
  fs.rmSync(path.join(dir, "objects"), { recursive: true, force: true });
  fs.rmSync(path.join(dir, "backups"), { recursive: true, force: true });
  return { docIds };
}

function userVersion(dbPath: string): number {
  const db = new DatabaseSync(dbPath);
  try {
    return Number((db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version);
  } finally {
    db.close();
  }
}

describe("Track 0 vault migration (v0 → v1)", () => {
  it("upgrades a legacy DB without touching legacy rows, backs it up, and backfills baselines", () => {
    const dir = makeTempDir();
    const { docIds } = buildLegacyV0Db(dir);
    const dbPath = path.join(dir, "3pace.db");
    const before = readLegacyRows(dbPath);
    expect(userVersion(dbPath)).toBe(0);

    const store = new ThreePaceStore(dir);
    expect(store.getSchemaVersion()).toBe(VAULT_SCHEMA_VERSION);
    expect(store.vault).not.toBeNull();
    const backups = fs.readdirSync(path.join(dir, "backups")).filter((f) => /^3pace\.pre-v1-\d+\.db$/.test(f));
    expect(backups).toHaveLength(1);
    const backupDb = new DatabaseSync(path.join(dir, "backups", backups[0]!));
    expect((backupDb.prepare("SELECT COUNT(*) AS n FROM entities WHERE collection = 'docs'").get() as { n: number }).n).toBe(
      (before.entities as Array<{ collection: string }>).filter((e) => e.collection === "docs").length,
    );
    backupDb.close();

    const written = store.vault!.runBaselineBackfill();
    expect(written).toBeGreaterThanOrEqual(3);
    for (const id of docIds) {
      const versions = store.vault!.listVersions(id);
      expect(versions).toHaveLength(1);
      expect(versions[0]).toMatchObject({ reason: "migration_baseline", actor: { kind: "system" }, seq: 1 });
    }
    store.close();

    const after = readLegacyRows(dbPath);
    expect(after.entities).toEqual(before.entities);
    expect(after.messages).toEqual(before.messages);
    for (const [key, value] of before.kv) expect(after.kv.get(key)).toBe(value);
  });

  it("is idempotent on reopen (no second backup, no duplicate baselines)", () => {
    const dir = makeTempDir();
    const { docIds } = buildLegacyV0Db(dir);
    const s1 = new ThreePaceStore(dir);
    s1.vault!.runBaselineBackfill();
    s1.close();
    const s2 = new ThreePaceStore(dir);
    expect(s2.vault!.runBaselineBackfill()).toBe(0);
    expect(s2.vault!.listVersions(docIds[0]!)).toHaveLength(1);
    expect(fs.readdirSync(path.join(dir, "backups"))).toHaveLength(1);
    s2.close();
  });

  it("aborts the upgrade (stays v0, store fully usable) when the backup cannot be written", () => {
    const dir = makeTempDir();
    buildLegacyV0Db(dir);
    fs.writeFileSync(path.join(dir, "backups"), "not a directory");
    const store = new ThreePaceStore(dir);
    expect(store.getSchemaVersion()).toBe(0);
    expect(store.vault).toBeNull();
    const crud = handleAssetAndStudioMutations(store);
    const res = crud.createDoc({ title: "still works", kind: "doc", content: "ok" });
    expect(res.ok).toBe(true);
    store.close();
    expect(userVersion(path.join(dir, "3pace.db"))).toBe(0);
  });

  it("creates fresh databases directly at v1 without a backup", () => {
    const dir = makeTempDir();
    const store = new ThreePaceStore(dir);
    expect(store.getSchemaVersion()).toBe(VAULT_SCHEMA_VERSION);
    expect(fs.existsSync(path.join(dir, "backups"))).toBe(false);
    expect(store.vault!.ftsAvailable).toBe(true);
    store.close();
  });
});
