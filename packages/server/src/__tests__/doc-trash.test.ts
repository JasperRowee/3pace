import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { TRASH_RETENTION_MS, type ServerEvent } from "@3pace/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { handleAssetAndStudioMutations } from "../crud-studio.ts";
import { ThreePaceStore } from "../db.ts";
import { startThreePaceServer, type RunningThreePaceServer } from "../index.ts";
import { listTrash, purgeTrashGroup, restoreFromTrash } from "../vault/doc-vault-ops.ts";

const tempDirs: string[] = [];
const stores: ThreePaceStore[] = [];
const servers: RunningThreePaceServer[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tp-vault-trash-"));
  tempDirs.push(dir);
  return dir;
}
function setup() {
  const store = new ThreePaceStore(makeTempDir());
  stores.push(store);
  return { store, crud: handleAssetAndStudioMutations(store) };
}

beforeEach(() => {
  process.env.THREE_PACE_TEST_MODE = "1";
  process.env.THREE_PACE_DEMO_SEED = "0";
});

afterEach(async () => {
  for (const srv of servers.splice(0)) await srv.close();
  for (const s of stores.splice(0)) s.close();
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe("Doc trash (soft delete, 30-day retention)", () => {
  it("moves deleted docs into the trash and restores them intact", () => {
    const { store, crud } = setup();
    const doc = crud.createDoc({ title: "合同", kind: "doc", content: "条款一\n条款二" }).doc;
    const before = store.getSnapshot().docs.find((d) => d.id === doc.id)!;
    const events: ServerEvent[] = [];
    store.subscribe((e) => events.push(e));

    const res = crud.deleteDoc(doc.id);
    expect(res.ok).toBe(true);
    expect(store.getSnapshot().docs.some((d) => d.id === doc.id)).toBe(false);
    const trash = listTrash(store);
    expect(trash.ok).toBe(true);
    if (!trash.ok) return;
    expect(trash.items).toHaveLength(1);
    expect(trash.items[0]).toMatchObject({ docId: doc.id, rootDocId: doc.id, title: "合同", childCount: 0 });
    expect(trash.items[0]!.purgeAt - trash.items[0]!.deletedAt).toBe(TRASH_RETENTION_MS);
    expect(events.find((e) => e.type === "doc_trashed")).toMatchObject({ docIds: [doc.id] });

    const restored = restoreFromTrash(store, doc.id);
    expect(restored).toMatchObject({ ok: true, restoredIds: [doc.id], alreadyRestored: false });
    const after = store.getSnapshot().docs.find((d) => d.id === doc.id)!;
    expect({ ...after, updatedAt: 0 }).toEqual({ ...before, updatedAt: 0 });
    expect(after.updatedAt).toBeGreaterThanOrEqual(before.updatedAt);
    expect(events.find((e) => e.type === "doc_restored")).toMatchObject({ docIds: [doc.id] });
    if (listTrash(store).ok) expect((listTrash(store) as { items: unknown[] }).items).toHaveLength(0);

    expect(restoreFromTrash(store, doc.id)).toMatchObject({ ok: true, alreadyRestored: true });
  });

  it("restores into the root when the original parent folder is gone", () => {
    const { store, crud } = setup();
    const folder = crud.createDoc({ title: "Folder", kind: "folder" }).doc;
    const child = crud.createDoc({ title: "Child", kind: "doc", parentId: folder.id, content: "x" }).doc;
    crud.deleteDoc(child.id);
    crud.deleteDoc(folder.id);
    purgeTrashGroup(store, folder.id);
    restoreFromTrash(store, child.id);
    expect(store.getSnapshot().docs.find((d) => d.id === child.id)!.parentId).toBeNull();
  });

  it("restores a whole folder group deleted with deleteChildren", () => {
    const { store, crud } = setup();
    const folder = crud.createDoc({ title: "Folder", kind: "folder" }).doc;
    const a = crud.createDoc({ title: "A", kind: "doc", parentId: folder.id, content: "a" }).doc;
    const b = crud.createDoc({ title: "B", kind: "sheet", parentId: folder.id }).doc;
    crud.deleteDoc(folder.id, { deleteChildren: true });
    const trash = listTrash(store) as { ok: true; items: Array<{ rootDocId: string; childCount: number }> };
    expect(trash.items).toHaveLength(1);
    expect(trash.items[0]).toMatchObject({ rootDocId: folder.id, childCount: 2 });

    const res = restoreFromTrash(store, a.id);
    expect(res.ok).toBe(true);
    const docs = store.getSnapshot().docs;
    for (const id of [folder.id, a.id, b.id]) expect(docs.some((d) => d.id === id)).toBe(true);
    expect(docs.find((d) => d.id === a.id)!.parentId).toBe(folder.id);
  });

  it("batch delete also goes through the trash", () => {
    const { store, crud } = setup();
    const a = crud.createDoc({ title: "A", kind: "doc", content: "a" }).doc;
    const b = crud.createDoc({ title: "B", kind: "doc", content: "b" }).doc;
    crud.batchDocs({ ids: [a.id, b.id], action: "delete" });
    const trash = listTrash(store) as { ok: true; items: Array<{ docId: string }> };
    expect(trash.items.map((i) => i.docId).sort()).toEqual([a.id, b.id].sort());
  });

  it("purges expired groups after 30 days and reclaims their exclusive attachment file", () => {
    const { store, crud } = setup();
    const attDir = path.join(store.dataDir, "attachments");
    fs.mkdirSync(attDir, { recursive: true });
    const attPath = path.join(attDir, "att_keep-a.bin");
    fs.writeFileSync(attPath, "binary");
    const doc = crud.createDoc({ title: "File", kind: "file", fileAttachmentId: "att_keep", fileName: "a.bin" }).doc;
    crud.deleteDoc(doc.id);
    expect(store.purgeExpiredTrash(Date.now() + 29 * 24 * 3600_000).purged).toEqual([]);
    expect(fs.existsSync(attPath)).toBe(true);
    const res = store.purgeExpiredTrash(Date.now() + 31 * 24 * 3600_000);
    expect(res.purged).toEqual([doc.id]);
    expect((listTrash(store) as { items: unknown[] }).items).toHaveLength(0);
    expect(store.vault!.listVersions(doc.id)).toHaveLength(0);
    expect(fs.existsSync(attPath)).toBe(false);
    expect(restoreFromTrash(store, doc.id)).toMatchObject({ ok: false, code: "TRASH_NOT_FOUND" });
  });
});

describe("Trash HTTP routes", () => {
  it("lists, restores and purges via /api/trash", async () => {
    const srv = await startThreePaceServer({ host: "127.0.0.1", port: 0, dataDir: makeTempDir() });
    servers.push(srv);
    const base = `http://127.0.0.1:${srv.port}`;
    const created = await (
      await fetch(`${base}/api/docs`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ title: "HTTP 文档", kind: "doc", content: "hello" }),
      })
    ).json();
    const docId = created.doc.id as string;
    await fetch(`${base}/api/docs/${docId}`, { method: "DELETE" });
    const list = await (await fetch(`${base}/api/trash`)).json();
    expect(list.items.map((i: { docId: string }) => i.docId)).toContain(docId);

    const restore = await fetch(`${base}/api/trash/${docId}/restore`, { method: "POST" });
    expect(restore.status).toBe(200);
    expect((await restore.json()).restoredIds).toEqual([docId]);

    await fetch(`${base}/api/docs/${docId}`, { method: "DELETE" });
    const purge = await fetch(`${base}/api/trash/${docId}`, { method: "DELETE" });
    expect(purge.status).toBe(200);
    const missing = await fetch(`${base}/api/trash/${docId}/restore`, { method: "POST" });
    expect(missing.status).toBe(404);
    expect(await missing.json()).toMatchObject({ ok: false, code: "TRASH_NOT_FOUND" });
  });
});
