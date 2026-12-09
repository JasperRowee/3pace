import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { ObjectCorruptError, ObjectStore } from "./object-store.ts";
import { applySchemaV1 } from "./schema-v1.ts";

const tempDirs: string[] = [];
function makeEnv() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tp-vault-objects-"));
  tempDirs.push(dir);
  const db = new DatabaseSync(path.join(dir, "test.db"));
  applySchemaV1(db);
  return { dir, db, store: new ObjectStore(db, dir) };
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function countObjectFiles(dir: string): number {
  const root = path.join(dir, "objects", "sha256");
  if (!fs.existsSync(root)) return 0;
  let n = 0;
  for (const sub of fs.readdirSync(root)) n += fs.readdirSync(path.join(root, sub)).length;
  return n;
}

describe("ObjectStore", () => {
  it("is content addressed and idempotent", () => {
    const { dir, store } = makeEnv();
    const a = store.put("hello world");
    const b = store.put(Buffer.from("hello world"));
    expect(a.sha).toMatch(/^[0-9a-f]{64}$/);
    expect(b.sha).toBe(a.sha);
    expect(countObjectFiles(dir)).toBe(1);
    expect(fs.existsSync(path.join(dir, "objects", "sha256", a.sha.slice(0, 2), a.sha))).toBe(true);
    expect(store.has(a.sha)).toBe(true);
  });

  it("round-trips raw bytes and picks codec by size", () => {
    const { store } = makeEnv();
    const small = store.put("x".repeat(100));
    const big = store.put("中文段落".repeat(2000));
    expect(small.codec).toBe("raw");
    expect(big.codec).toBe("gzip");
    expect(big.sizeStored).toBeLessThan(big.sizeRaw);
    expect(store.getText(small.sha)).toBe("x".repeat(100));
    expect(store.getText(big.sha)).toBe("中文段落".repeat(2000));
  });

  it("throws ObjectCorruptError when the file is tampered", () => {
    const { dir, store } = makeEnv();
    const ref = store.put("x".repeat(50));
    fs.writeFileSync(path.join(dir, "objects", "sha256", ref.sha.slice(0, 2), ref.sha), "tampered");
    expect(() => store.get(ref.sha)).toThrow(ObjectCorruptError);
  });

  it("gc removes only unreferenced objects older than the grace period", () => {
    const { db, store } = makeEnv();
    const now = Date.now();
    const orphanOld = store.put("orphan-old", now - 48 * 3600_000);
    const referencedOld = store.put("referenced-old", now - 48 * 3600_000);
    const orphanNew = store.put("orphan-new", now);
    db.prepare(
      `INSERT INTO doc_versions (id, doc_id, seq, parent_id, body_sha, title, kind, actor_kind, actor_id, reason, label, review_id, pinned, size_raw, created_at)
       VALUES ('dv_1','doc_1',1,NULL,?,'t','doc','system',NULL,'test',NULL,NULL,0,1,?)`,
    ).run(referencedOld.sha, now);
    const removed = store.gc(now);
    expect(removed).toBe(1);
    expect(store.has(orphanOld.sha)).toBe(false);
    expect(store.has(referencedOld.sha)).toBe(true);
    expect(store.has(orphanNew.sha)).toBe(true);
  });
});
