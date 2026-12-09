import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { handleAssetAndStudioMutations } from "../crud-studio.ts";
import { ThreePaceStore } from "../db.ts";
import { startThreePaceServer, type RunningThreePaceServer } from "../index.ts";
import { restoreFromTrash, searchDocs } from "../vault/doc-vault-ops.ts";

const tempDirs: string[] = [];
const stores: ThreePaceStore[] = [];
const servers: RunningThreePaceServer[] = [];
function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tp-vault-search-"));
  tempDirs.push(dir);
  return dir;
}
function setup() {
  const store = new ThreePaceStore(makeTempDir());
  stores.push(store);
  return { store, crud: handleAssetAndStudioMutations(store) };
}
const all = () => true;

beforeEach(() => {
  process.env.THREE_PACE_TEST_MODE = "1";
  process.env.THREE_PACE_DEMO_SEED = "0";
});
afterEach(async () => {
  for (const srv of servers.splice(0)) await srv.close();
  for (const s of stores.splice(0)) s.close();
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe("Doc full-text search", () => {
  it("uses FTS5 trigram for >= 3 Chinese characters and marks the snippet", () => {
    const { store, crud } = setup();
    const doc = crud.createDoc({ title: "季度规划", kind: "doc", content: "本季度重点推进统一托管引擎与回收站" }).doc;
    crud.createDoc({ title: "无关", kind: "doc", content: "完全不同的内容" });
    const res = searchDocs(store, "托管引擎", { canRead: all });
    expect(res.engine).toBe("fts5");
    expect(res.hits.map((h) => h.docId)).toEqual([doc.id]);
    expect(res.hits[0]!.snippet).toContain("[托管引擎]");
  });

  it("indexes sheet cells and keeps the index fresh after edits", () => {
    const { store, crud } = setup();
    const sheet = crud.createDoc({ title: "账本", kind: "sheet" }).doc;
    store.mutate("doc_patched", (snap) => {
      const d = snap.docs.find((x) => x.id === sheet.id)!;
      d.sheets = [{ id: "s1", title: "Sheet1", frozenRows: 0, frozenCols: 0, colWidths: {}, rows: [[{ raw: "服务器费用" }, { raw: "1200" }]] }];
    });
    expect(searchDocs(store, "服务器费用", { canRead: all }).hits.map((h) => h.docId)).toEqual([sheet.id]);
    crud.patchDoc(sheet.id, { title: "账本 2026" });
    expect(searchDocs(store, "2026", { canRead: all }).hits.map((h) => h.docId)).toEqual([sheet.id]);
  });

  it("falls back to a scan for 1–2 character queries", () => {
    const { store, crud } = setup();
    const doc = crud.createDoc({ title: "合同", kind: "doc", content: "甲方乙方" }).doc;
    const res = searchDocs(store, "乙方", { canRead: all });
    expect(res.engine).toBe("scan");
    expect(res.hits.map((h) => h.docId)).toEqual([doc.id]);
    expect(res.hits[0]!.snippet).toContain("[乙方]");
  });

  it("filters out docs the caller cannot read", () => {
    const { store, crud } = setup();
    const visible = crud.createDoc({ title: "公开", kind: "doc", content: "统一托管引擎 A" }).doc;
    crud.createDoc({ title: "私密", kind: "doc", content: "统一托管引擎 B" });
    const res = searchDocs(store, "统一托管", { canRead: (d) => d.id === visible.id });
    expect(res.hits.map((h) => h.docId)).toEqual([visible.id]);
  });

  it("hides trashed docs and shows them again after restore", () => {
    const { store, crud } = setup();
    const doc = crud.createDoc({ title: "草稿", kind: "doc", content: "可恢复的段落内容" }).doc;
    crud.deleteDoc(doc.id);
    expect(searchDocs(store, "可恢复的", { canRead: all }).hits).toEqual([]);
    restoreFromTrash(store, doc.id);
    expect(searchDocs(store, "可恢复的", { canRead: all }).hits.map((h) => h.docId)).toEqual([doc.id]);
  });

  it("does not throw on FTS syntax characters", () => {
    const { store, crud } = setup();
    crud.createDoc({ title: "x", kind: "doc", content: 'say "hello*" now' });
    expect(() => searchDocs(store, '"hello*"', { canRead: all })).not.toThrow();
    expect(() => searchDocs(store, "a OR b NEAR(", { canRead: all })).not.toThrow();
    expect(searchDocs(store, '"hello*"', { canRead: all }).hits).toHaveLength(1);
  });

  it("scans when FTS5 is unavailable", () => {
    const { store, crud } = setup();
    const doc = crud.createDoc({ title: "fallback", kind: "doc", content: "统一托管引擎" }).doc;
    (store.vault as unknown as { ftsAvailable: boolean }).ftsAvailable = false;
    const res = searchDocs(store, "托管引擎", { canRead: all });
    expect(res.engine).toBe("scan");
    expect(res.hits.map((h) => h.docId)).toEqual([doc.id]);
  });

  it("serves GET /api/docs/search", async () => {
    const srv = await startThreePaceServer({ host: "127.0.0.1", port: 0, dataDir: makeTempDir() });
    servers.push(srv);
    const crud = handleAssetAndStudioMutations(srv.store);
    const doc = crud.createDoc({ title: "接口", kind: "doc", content: "搜索接口验证" }).doc;
    const res = await fetch(`http://127.0.0.1:${srv.port}/api/docs/search?q=${encodeURIComponent("接口验证")}`);
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json).toMatchObject({ ok: true, engine: "fts5" });
    expect(json.hits.map((h: { docId: string }) => h.docId)).toEqual([doc.id]);
  });
});
