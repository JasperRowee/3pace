/**
 * Track 0 vault schema — additive only. Never ALTERs or rewrites entities / messages / kv_state rows.
 *   v1: objects / doc_versions / doc_trash / doc_provenance (+ FTS5 doc_fts)
 *   v2: column-complete immutability trigger for doc_versions (only pinned / label may change) and
 *       doc_fts_state (which body each FTS row was built from, for reconcile on reopen).
 */
import fs from "node:fs";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";

export const VAULT_SCHEMA_VERSION = 2;

const DDL_V1 = `
CREATE TABLE IF NOT EXISTS objects (
  sha TEXT PRIMARY KEY,
  codec TEXT NOT NULL CHECK (codec IN ('gzip','raw')),
  size_raw INTEGER NOT NULL,
  size_stored INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS doc_versions (
  id TEXT PRIMARY KEY,
  doc_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  parent_id TEXT,
  body_sha TEXT NOT NULL,
  title TEXT NOT NULL,
  kind TEXT NOT NULL,
  actor_kind TEXT NOT NULL CHECK (actor_kind IN ('person','bot','system','p2p')),
  actor_id TEXT,
  reason TEXT NOT NULL,
  label TEXT,
  review_id TEXT,
  pinned INTEGER NOT NULL DEFAULT 0,
  size_raw INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE (doc_id, seq)
);
CREATE INDEX IF NOT EXISTS idx_dv_doc ON doc_versions (doc_id, seq DESC);
CREATE INDEX IF NOT EXISTS idx_dv_sha ON doc_versions (body_sha);
CREATE TABLE IF NOT EXISTS doc_trash (
  doc_id TEXT PRIMARY KEY,
  root_doc_id TEXT NOT NULL,
  data_json TEXT NOT NULL,
  artifacts_json TEXT,
  body_sha TEXT NOT NULL,
  original_parent_id TEXT,
  original_position INTEGER NOT NULL,
  deleted_by_kind TEXT NOT NULL,
  deleted_by_id TEXT,
  deleted_at INTEGER NOT NULL,
  purge_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_trash_purge ON doc_trash (purge_at);
CREATE INDEX IF NOT EXISTS idx_trash_root ON doc_trash (root_doc_id);
CREATE TABLE IF NOT EXISTS doc_provenance (
  doc_id TEXT NOT NULL,
  source_kind TEXT NOT NULL,
  source_path TEXT NOT NULL,
  source_sha TEXT NOT NULL,
  imported_at INTEGER NOT NULL,
  PRIMARY KEY (source_kind, source_path, source_sha)
);
`;

const DDL_V2 = `
DROP TRIGGER IF EXISTS trg_dv_immutable;
CREATE TRIGGER IF NOT EXISTS trg_dv_immutable_v2
  BEFORE UPDATE ON doc_versions
  WHEN NEW.id IS NOT OLD.id
    OR NEW.doc_id IS NOT OLD.doc_id
    OR NEW.seq IS NOT OLD.seq
    OR NEW.parent_id IS NOT OLD.parent_id
    OR NEW.body_sha IS NOT OLD.body_sha
    OR NEW.title IS NOT OLD.title
    OR NEW.kind IS NOT OLD.kind
    OR NEW.actor_kind IS NOT OLD.actor_kind
    OR NEW.actor_id IS NOT OLD.actor_id
    OR NEW.reason IS NOT OLD.reason
    OR NEW.review_id IS NOT OLD.review_id
    OR NEW.size_raw IS NOT OLD.size_raw
    OR NEW.created_at IS NOT OLD.created_at
  BEGIN SELECT RAISE(ABORT, 'doc_versions is immutable (only pinned / label may change)'); END;
CREATE TABLE IF NOT EXISTS doc_fts_state (
  doc_id TEXT PRIMARY KEY,
  body_sha TEXT NOT NULL,
  title TEXT NOT NULL,
  indexed_at INTEGER NOT NULL
);
`;

const FTS_DDL = `CREATE VIRTUAL TABLE IF NOT EXISTS doc_fts USING fts5(doc_id UNINDEXED, kind UNINDEXED, title, body, tokenize='trigram');`;

/** Creates the v1 tables (idempotent). Does not touch user_version. */
export function applySchemaV1(db: DatabaseSync): void {
  db.exec(DDL_V1);
}

/** v2 additions (idempotent): immutability trigger + FTS state table. */
export function applySchemaV2(db: DatabaseSync): void {
  db.exec(DDL_V2);
}

/** Every current vault table / trigger (idempotent). */
export function applyVaultSchema(db: DatabaseSync): void {
  applySchemaV1(db);
  applySchemaV2(db);
}

/** Creates the FTS5 trigram table if the bundled SQLite supports it. */
export function probeFts(db: DatabaseSync): boolean {
  try {
    db.exec(FTS_DDL);
    db.prepare("SELECT COUNT(*) AS n FROM doc_fts").get();
    return true;
  } catch {
    return false;
  }
}

export function readUserVersion(db: DatabaseSync): number {
  const row = db.prepare("PRAGMA user_version").get() as { user_version?: number } | undefined;
  return Number(row?.user_version ?? 0);
}

export interface MigrationResult {
  version: number;
  migrated: boolean;
  backupPath: string | null;
  ftsAvailable: boolean;
  error: string | null;
}

function sqlQuote(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

/**
 * Upgrades the vault schema to VAULT_SCHEMA_VERSION (0 → 2 or 1 → 2).
 * When `backupExisting` is true (an already-seeded user DB) a full `VACUUM INTO` backup must succeed first
 * (`backups/3pace.pre-v<target-step>-<ts>.db`); on backup failure the DB stays on its current version.
 */
export function migrateVault(
  db: DatabaseSync,
  dataDir: string,
  opts: { backupExisting: boolean; now?: number },
): MigrationResult {
  const current = readUserVersion(db);
  if (current >= VAULT_SCHEMA_VERSION) {
    applyVaultSchema(db);
    const ftsAvailable = probeFts(db);
    return { version: current, migrated: false, backupPath: null, ftsAvailable, error: null };
  }
  let backupPath: string | null = null;
  // v0 DBs have nothing of ours yet; v1 DBs already hold versions — both are backed up before DDL runs.
  if (opts.backupExisting || current >= 1) {
    try {
      const backupDir = path.join(dataDir, "backups");
      fs.mkdirSync(backupDir, { recursive: true });
      backupPath = path.join(backupDir, `3pace.pre-v${current + 1}-${opts.now ?? Date.now()}.db`);
      db.exec(`VACUUM INTO ${sqlQuote(backupPath)}`);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.error(`[vault] pre-v${current + 1} backup failed; staying on schema v${current}:`, message);
      // Stay on the current schema. The FTS index bookkeeping (doc_fts_state) only exists from v2 on, so a
      // v1 DB runs with FTS disabled: search falls back to the in-memory scan; reconcile rebuilds the index
      // once a later start manages the backup + v2 migration.
      return { version: current, migrated: false, backupPath: null, ftsAvailable: false, error: message };
    }
  }
  db.exec("BEGIN IMMEDIATE");
  try {
    applyVaultSchema(db);
    db.exec(`PRAGMA user_version = ${VAULT_SCHEMA_VERSION}`);
    db.exec("COMMIT");
  } catch (err) {
    try {
      db.exec("ROLLBACK");
    } catch {
      // transaction already closed
    }
    const message = err instanceof Error ? err.message : String(err);
    console.error(`[vault] v${VAULT_SCHEMA_VERSION} migration failed; staying on schema v${current}:`, message);
    return { version: current, migrated: false, backupPath, ftsAvailable: false, error: message };
  }
  const ftsAvailable = probeFts(db);
  return { version: VAULT_SCHEMA_VERSION, migrated: true, backupPath, ftsAvailable, error: null };
}

/** @deprecated kept for callers of the first Track 0 build */
export const migrateToV1 = migrateVault;
