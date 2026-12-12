import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { tokenize, type FtsCandidate, type FtsSearchAdapter, type RecallDocument } from "@3pace/kernel";

export const KERNEL_RECALL_DB_FILENAME = "kernel-recall.sqlite";

export interface KernelRecallFtsOptions {
  readonly dataDir: string;
  readonly filename?: string;
  readonly log?: (msg: string, err?: unknown) => void;
  /** Test-only hook to simulate an environment without SQLite FTS5 support. */
  readonly forceUnavailable?: boolean;
}

export interface KernelRecallFtsAdapter extends FtsSearchAdapter {
  readonly dbPath: string;
  isAvailable(): boolean;
  upsert(doc: RecallDocument): void;
  remove(id: string): void;
  clear(): void;
  searchSync(match: string, limit: number, allowedIds: ReadonlySet<string>): readonly FtsCandidate[];
  close(): void;
}

const MAX_IN_CLAUSE_IDS = 400;

export function createKernelRecallFtsAdapter(opts: KernelRecallFtsOptions): KernelRecallFtsAdapter {
  const filename = opts.filename?.trim() || KERNEL_RECALL_DB_FILENAME;
  const dbPath = path.join(opts.dataDir, filename);
  const log = opts.log ?? ((msg, err) => console.warn(`[kernel-recall-fts] ${msg}`, err ?? ""));

  let db: DatabaseSync | null = null;
  let available = false;
  let loggedUnavailable = false;
  let closed = false;

  const markUnavailable = (reason: string, err?: unknown): void => {
    available = false;
    if (db) {
      try {
        db.close();
      } catch {
        // ignore close failure
      }
      db = null;
    }
    if (!loggedUnavailable) {
      loggedUnavailable = true;
      log(reason, err);
    }
  };

  if (opts.forceUnavailable) {
    markUnavailable("FTS5 unavailable (forced), degrading to empty results");
  } else {
    try {
      fs.mkdirSync(opts.dataDir, { recursive: true });
      db = new DatabaseSync(dbPath);
      db.exec("PRAGMA journal_mode = WAL;");
      db.exec("PRAGMA synchronous = NORMAL;");
      db.exec(`
        CREATE VIRTUAL TABLE IF NOT EXISTS recall_fts USING fts5(
          doc_id UNINDEXED,
          thread_id UNINDEXED,
          project_id UNINDEXED,
          scope UNINDEXED,
          title,
          content,
          tokens,
          tokenize='unicode61'
        );
      `);
      available = true;
    } catch (err) {
      markUnavailable("FTS5 unavailable, degrading to empty results", err);
    }
  }

  const upsert = (doc: RecallDocument): void => {
    if (closed || !available || !db) return;
    try {
      const tokens = tokenize(`${doc.title ?? ""} ${doc.content ?? ""}`).join(" ");
      db.prepare("DELETE FROM recall_fts WHERE doc_id = ?").run(doc.id);
      db.prepare(
        "INSERT INTO recall_fts (doc_id, thread_id, project_id, scope, title, content, tokens) VALUES (?, ?, ?, ?, ?, ?, ?)",
      ).run(
        doc.id,
        doc.threadId ?? "",
        doc.projectId ?? "",
        doc.scope ?? "private",
        doc.title ?? "",
        doc.content ?? "",
        tokens,
      );
    } catch (err) {
      markUnavailable("FTS5 write failed, degrading to empty results", err);
    }
  };

  const remove = (id: string): void => {
    if (closed || !available || !db) return;
    try {
      db.prepare("DELETE FROM recall_fts WHERE doc_id = ?").run(id);
    } catch (err) {
      markUnavailable("FTS5 delete failed, degrading to empty results", err);
    }
  };

  const clear = (): void => {
    if (closed || !available || !db) return;
    try {
      db.exec("DELETE FROM recall_fts;");
    } catch (err) {
      markUnavailable("FTS5 clear failed, degrading to empty results", err);
    }
  };

  const searchSync = (
    match: string,
    limit: number,
    allowedIds: ReadonlySet<string>,
  ): readonly FtsCandidate[] => {
    if (closed || !available || !db) return [];
    const trimmed = match.trim();
    if (!trimmed || limit <= 0 || allowedIds.size === 0) return [];

    const idList = Array.from(allowedIds);
    const merged = new Map<string, FtsCandidate>();

    try {
      for (let offset = 0; offset < idList.length; offset += MAX_IN_CLAUSE_IDS) {
        const slice = idList.slice(offset, offset + MAX_IN_CLAUSE_IDS);
        const placeholders = slice.map(() => "?").join(",");
        const stmt = db.prepare(`
          SELECT doc_id, bm25(recall_fts) AS rank
          FROM recall_fts
          WHERE recall_fts MATCH ? AND doc_id IN (${placeholders})
          ORDER BY rank ASC
          LIMIT ?
        `);
        const rows = stmt.all(trimmed, ...slice, limit) as Array<{ doc_id: string; rank: number }>;
        for (const row of rows) {
          if (typeof row.doc_id !== "string" || !allowedIds.has(row.doc_id)) continue;
          const rawRank = typeof row.rank === "number" && Number.isFinite(row.rank) ? row.rank : -0.001;
          const score = rawRank === 0 ? -0.001 : rawRank;
          const existing = merged.get(row.doc_id);
          // More negative bm25 rank means higher relevance
          if (!existing || score < existing.score) {
            merged.set(row.doc_id, { id: row.doc_id, score });
          }
        }
      }
    } catch (err) {
      markUnavailable("FTS5 query failed, degrading to empty results", err);
      return [];
    }

    return Array.from(merged.values())
      .sort((a, b) => a.score - b.score)
      .slice(0, limit);
  };

  const search = async (
    match: string,
    limit: number,
    allowedIds: ReadonlySet<string>,
  ): Promise<readonly FtsCandidate[]> => searchSync(match, limit, allowedIds);

  const close = (): void => {
    if (closed) return;
    closed = true;
    available = false;
    if (db) {
      try {
        db.close();
      } catch {
        // ignore close failure
      }
      db = null;
    }
  };

  return {
    dbPath,
    isAvailable: () => available && !closed,
    upsert,
    remove,
    clear,
    searchSync,
    search,
    close,
  };
}
