/**
 * Content-addressed cold object store: <dataDir>/objects/sha256/<2>/<64hex>.
 * sha256 is computed over the uncompressed bytes; files are gzip'd when >= 1KB.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import type { DatabaseSync } from "node:sqlite";

export type ObjectCodec = "gzip" | "raw";

export interface ObjectRef {
  sha: string;
  codec: ObjectCodec;
  sizeRaw: number;
  sizeStored: number;
}

export class ObjectCorruptError extends Error {
  public readonly code = "OBJECT_CORRUPT";
  constructor(public readonly sha: string, detail?: string) {
    super(`Object ${sha} is corrupt${detail ? `: ${detail}` : ""}`);
    this.name = "ObjectCorruptError";
  }
}

export class ObjectNotFoundError extends Error {
  public readonly code = "OBJECT_NOT_FOUND";
  constructor(public readonly sha: string) {
    super(`Object ${sha} not found`);
    this.name = "ObjectNotFoundError";
  }
}

const GZIP_THRESHOLD_BYTES = 1024;
export const OBJECT_GC_GRACE_MS = 24 * 60 * 60 * 1000;
const SHA_RE = /^[0-9a-f]{64}$/;

export function sha256Hex(bytes: Buffer | string): string {
  return crypto.createHash("sha256").update(bytes).digest("hex");
}

export class ObjectStore {
  public readonly root: string;
  private readonly tmpDir: string;

  constructor(
    private readonly db: DatabaseSync,
    dataDir: string,
  ) {
    this.root = path.join(dataDir, "objects", "sha256");
    this.tmpDir = path.join(dataDir, "objects", "tmp");
  }

  public pathFor(sha: string): string {
    if (!SHA_RE.test(sha)) throw new Error(`Invalid object sha: ${sha}`);
    return path.join(this.root, sha.slice(0, 2), sha);
  }

  public has(sha: string): boolean {
    if (!SHA_RE.test(sha)) return false;
    const row = this.db.prepare("SELECT 1 AS ok FROM objects WHERE sha = ?").get(sha);
    return Boolean(row) && fs.existsSync(this.pathFor(sha));
  }

  /** Idempotent: writing the same bytes twice yields the same ref and a single file. */
  public put(data: Buffer | string, createdAt = Date.now()): ObjectRef {
    const raw = typeof data === "string" ? Buffer.from(data, "utf8") : data;
    const sha = sha256Hex(raw);
    const existing = this.db
      .prepare("SELECT codec, size_raw, size_stored FROM objects WHERE sha = ?")
      .get(sha) as { codec: ObjectCodec; size_raw: number; size_stored: number } | undefined;
    const target = this.pathFor(sha);
    if (existing && fs.existsSync(target)) {
      return { sha, codec: existing.codec, sizeRaw: Number(existing.size_raw), sizeStored: Number(existing.size_stored) };
    }
    const codec: ObjectCodec = raw.length >= GZIP_THRESHOLD_BYTES ? "gzip" : "raw";
    const stored = codec === "gzip" ? zlib.gzipSync(raw) : raw;
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.mkdirSync(this.tmpDir, { recursive: true });
    const tmp = path.join(this.tmpDir, `${sha}.${process.pid}.${crypto.randomBytes(4).toString("hex")}`);
    const fd = fs.openSync(tmp, "w");
    try {
      fs.writeSync(fd, stored);
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(tmp, target);
    this.db
      .prepare(
        "INSERT INTO objects (sha, codec, size_raw, size_stored, created_at) VALUES (?, ?, ?, ?, ?) " +
          "ON CONFLICT(sha) DO UPDATE SET codec = excluded.codec, size_stored = excluded.size_stored",
      )
      .run(sha, codec, raw.length, stored.length, createdAt);
    return { sha, codec, sizeRaw: raw.length, sizeStored: stored.length };
  }

  /** Reads and verifies the object; throws ObjectCorruptError on hash mismatch. */
  public get(sha: string): Buffer {
    const target = this.pathFor(sha);
    if (!fs.existsSync(target)) throw new ObjectNotFoundError(sha);
    const row = this.db.prepare("SELECT codec FROM objects WHERE sha = ?").get(sha) as { codec: ObjectCodec } | undefined;
    const stored = fs.readFileSync(target);
    let raw: Buffer;
    const isGzip = stored.length >= 2 && stored[0] === 0x1f && stored[1] === 0x8b;
    try {
      raw = (row?.codec ?? (isGzip ? "gzip" : "raw")) === "gzip" ? zlib.gunzipSync(stored) : stored;
    } catch (err) {
      throw new ObjectCorruptError(sha, err instanceof Error ? err.message : String(err));
    }
    if (sha256Hex(raw) !== sha) throw new ObjectCorruptError(sha, "hash mismatch");
    return raw;
  }

  public getText(sha: string): string {
    return this.get(sha).toString("utf8");
  }

  /** Deletes objects referenced by no version / trash row and older than the grace period. */
  public gc(now = Date.now(), graceMs = OBJECT_GC_GRACE_MS): number {
    const rows = this.db
      .prepare(
        `SELECT sha FROM objects o
         WHERE o.created_at < ?
           AND NOT EXISTS (SELECT 1 FROM doc_versions v WHERE v.body_sha = o.sha)
           AND NOT EXISTS (SELECT 1 FROM doc_trash t WHERE t.body_sha = o.sha)`,
      )
      .all(now - graceMs) as Array<{ sha: string }>;
    const del = this.db.prepare("DELETE FROM objects WHERE sha = ?");
    let removed = 0;
    for (const { sha } of rows) {
      try {
        fs.rmSync(this.pathFor(sha), { force: true });
        del.run(sha);
        removed += 1;
      } catch (err) {
        console.error("[vault] object gc failed", sha, err);
      }
    }
    return removed;
  }
}
