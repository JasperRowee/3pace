import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Friend } from "@3pace/shared";
import { handleAssetAndStudioMutations } from "../crud-studio.ts";
import { ThreePaceStore } from "../db.ts";
import { startThreePaceServer, type RunningThreePaceServer } from "../index.ts";
import { upsertIncomingDocIntoSnapshot } from "../p2p/sync.ts";

/** Track 0 rework #3: purge reclaims attachments by reference; restore clears the local P2P tombstone. */
const tempDirs: string[] = [];
const stores: ThreePaceStore[] = [];
const servers: RunningThreePaceServer[] = [];
const DAY = 24 * 3600_000;
function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tp-vault-trash-life-"));
  tempDirs.push(dir);
  return dir;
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

describe("purge reclaims attachments that nothing else references", () => {
  it("deletes exclusive attachments and keeps ones still used by live docs, messages, other trash or pinned versions", () => {
    const store = new ThreePaceStore(tempDir());
    stores.push(store);
    const crud = handleAssetAndStudioMutations(store);
    const attDir = path.join(store.dataDir, "attachments");
    fs.mkdirSync(attDir, { recursive: true });
    const file = (name: string) => {
      const p = path.join(attDir, name);
      fs.writeFileSync(p, name);
      return p;
    };
    const own = file("att_own-a.bin");
    const ownUrl = file("report-only.pdf");
    const shared = file("att_shared-b.bin");
    const inMessage = file("att_msg-c.bin");
    const inOtherTrash = file("att_trash2-d.bin");
    const pinned = file("att_pin-e.pdf");

    const exclusive = crud.createDoc({ title: "own", kind: "file", fileAttachmentId: "att_own", fileName: "a.bin" }).doc;
    const byUrl = crud.createDoc({ title: "url", kind: "pdf", pdfUrl: "/api/attachments/report-only.pdf" } as never).doc;
    const sharedTrashed = crud.createDoc({ title: "shared", kind: "file", fileAttachmentId: "att_shared", fileName: "b.bin" }).doc;
    crud.createDoc({ title: "live copy", kind: "file", fileAttachmentId: "att_shared", fileName: "b.bin" });
    const msgTrashed = crud.createDoc({ title: "msg", kind: "file", fileAttachmentId: "att_msg", fileName: "c.bin" }).doc;
    const keepInTrash = crud.createDoc({ title: "other trash", kind: "file", fileAttachmentId: "att_trash2", fileName: "d.bin" }).doc;
    const expiringTwin = crud.createDoc({ title: "twin", kind: "file", fileAttachmentId: "att_trash2", fileName: "d.bin" }).doc;
    const pinnedDoc = crud.createDoc({ title: "pinned", kind: "pdf", pdfAttachmentId: "att_pin", pdfFileName: "e.pdf" } as never).doc;
    store.vault!.updateVersionFlags(pinnedDoc.id, store.vault!.listVersions(pinnedDoc.id)[0]!.id, { pinned: true });

    store.mutate("message_with_attachment", (snap) => {
      const threadId = snap.threads[0]?.id ?? "t_test";
      (snap.messagesByThread[threadId] ??= []).push({
        id: "m_att",
        threadId,
        role: "user",
        text: "see file",
        createdAt: Date.now(),
        attachments: [{ id: "att_msg", name: "c.bin", localPath: inMessage, mimeType: "application/octet-stream" }],
      } as never);
    });

    const t0 = Date.now();
    for (const d of [exclusive, byUrl, sharedTrashed, msgTrashed, expiringTwin, pinnedDoc]) crud.deleteDoc(d.id);
    // Deleted later: still inside its retention window when the others expire.
    store.mutate("age_other_trash", () => undefined);
    crud.deleteDoc(keepInTrash.id);
    store.vault!["db"].prepare("UPDATE doc_trash SET purge_at = ? WHERE doc_id = ?").run(t0 + 60 * DAY, keepInTrash.id);

    const res = store.purgeExpiredTrash(t0 + 31 * DAY);
    expect(res.purged.sort()).toEqual([exclusive.id, byUrl.id, sharedTrashed.id, msgTrashed.id, expiringTwin.id, pinnedDoc.id].sort());

    expect(fs.existsSync(own)).toBe(false);
    expect(fs.existsSync(ownUrl)).toBe(false);
    expect(fs.existsSync(shared)).toBe(true);
    expect(fs.existsSync(inMessage)).toBe(true);
    expect(fs.existsSync(inOtherTrash)).toBe(true);
    expect(fs.existsSync(pinned)).toBe(true);
    expect(res.attachmentsRemoved.sort()).toEqual(["att_own-a.bin", "report-only.pdf"]);
  });

  it("explicit purge of one group reclaims its exclusive attachment immediately", () => {
    const store = new ThreePaceStore(tempDir());
    stores.push(store);
    const crud = handleAssetAndStudioMutations(store);
    const attDir = path.join(store.dataDir, "attachments");
    fs.mkdirSync(attDir, { recursive: true });
    const p = path.join(attDir, "att_solo-x.bin");
    fs.writeFileSync(p, "x");
    const doc = crud.createDoc({ title: "solo", kind: "file", fileAttachmentId: "att_solo", fileName: "x.bin" }).doc;
    crud.deleteDoc(doc.id);
    expect(fs.existsSync(p)).toBe(true);
    store.purgeTrashGroup(doc.id);
    expect(fs.existsSync(p)).toBe(false);
  });
});

describe("restore re-publishes to peers", () => {
  it("clears the local P2P tombstone written on delete", async () => {
    const dir = tempDir();
    const srv = await startThreePaceServer({ host: "127.0.0.1", port: 0, dataDir: dir });
    servers.push(srv);
    const base = `http://127.0.0.1:${srv.port}`;
    const created = await (
      await fetch(`${base}/api/docs`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ title: "P2P 文档", kind: "doc", content: "hello" }),
      })
    ).json();
    const docId = created.doc.id as string;
    await fetch(`${base}/api/docs/${docId}`, { method: "DELETE" });
    const tombFile = path.join(dir, "deleted-docs.json");
    expect(JSON.parse(fs.readFileSync(tombFile, "utf8"))[docId]).toBeTypeOf("number");

    const restore = await fetch(`${base}/api/trash/${docId}/restore`, { method: "POST" });
    expect(restore.status).toBe(200);
    expect(JSON.parse(fs.readFileSync(tombFile, "utf8"))[docId]).toBeUndefined();
  });

  it("a peer holding the delete tombstone accepts the restored doc as a new upsert", () => {
    const peer = new ThreePaceStore(tempDir());
    stores.push(peer);
    const owner: Friend = { id: "f_owner", name: "Owner", nodeId: "iroh://ownerraw" } as never;
    const deletedAt = Date.now() - 5_000;
    const incoming = {
      id: "doc_restored_1",
      title: "已恢复",
      kind: "doc",
      content: "back",
      ownerId: "f_owner",
      ownerNodeId: "iroh://ownerraw",
      visibility: "shared",
      grants: [],
      createdAt: deletedAt - 10_000,
    };
    const snapStale = peer.getSnapshot();
    expect(
      upsertIncomingDocIntoSnapshot(snapStale, { ...incoming, updatedAt: deletedAt }, null, null, Date.now(), {
        senderFriend: owner,
        senderRawNodeId: "ownerraw",
        docTombstones: { doc_restored_1: deletedAt },
      }),
    ).toBeNull();
    const snap = peer.getSnapshot();
    const rebuilt = upsertIncomingDocIntoSnapshot(snap, { ...incoming, updatedAt: deletedAt + 1 }, null, null, Date.now(), {
      senderFriend: owner,
      senderRawNodeId: "ownerraw",
      docTombstones: { doc_restored_1: deletedAt },
    });
    expect(rebuilt?.id).toBe("doc_restored_1");
    expect(snap.docs.some((d) => d.id === "doc_restored_1")).toBe(true);
  });
});
