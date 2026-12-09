import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { handleAssetAndStudioMutations } from "../crud-studio.ts";
import type { ThreePaceStore } from "../db.ts";
import { evaluateDocAccess, resolveVaultActor } from "../vault/doc-access.ts";
import { startThreePaceServer, type RunningThreePaceServer } from "../index.ts";

/**
 * Track 0 vault authorization.
 *  - The HTTP caller's identity comes from the trusted request context only (loopback desktop / paired
 *    mobile / verified MCP session = the local user). A self-reported `actorUserId` is ignored.
 *  - Trash restore / purge authorize every doc of the affected group, not just the URL doc.
 *  - Denials never surface as a silent 403 — they create an ActionCard + needsYou item instead.
 */
const tempDirs: string[] = [];
const servers: RunningThreePaceServer[] = [];
const FRIEND = "friend_outsider";
const FRIEND_NODE = "friendnode0000000000000000000000000000000000000000000000000000abcd";

beforeEach(() => {
  process.env.THREE_PACE_TEST_MODE = "1";
  process.env.THREE_PACE_DEMO_SEED = "0";
});
afterEach(async () => {
  for (const srv of servers.splice(0)) await srv.close();
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

async function boot() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tp-vault-access-"));
  tempDirs.push(dir);
  const srv = await startThreePaceServer({ host: "127.0.0.1", port: 0, dataDir: dir });
  servers.push(srv);
  const base = `http://127.0.0.1:${srv.port}`;
  const crud = handleAssetAndStudioMutations(srv.store);
  const json = async (res: Response) => ({ status: res.status, body: (await res.json()) as Record<string, unknown> });
  const post = (p: string, body: unknown = {}) =>
    fetch(`${base}${p}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }).then(json);
  return { srv, base, crud, json, post };
}

function expectApprovalCard(out: { status: number; body: Record<string, unknown> }) {
  expect(out.status).not.toBe(403);
  expect(out.body).toMatchObject({ ok: false, status: "confirmation_required", code: "FORBIDDEN_NEEDS_APPROVAL" });
  expect(out.body.actionCard).toBeTruthy();
  expect(out.body.needsYou).toBeTruthy();
}

/** Makes `docId` look like a doc another node owns and synced to us (read-only unless granted). */
function makeRemoteOwned(store: ThreePaceStore, docId: string, opts: { grantMeWrite?: boolean } = {}) {
  store.mutate("p2p_doc_sync", (snap) => {
    const d = snap.docs.find((x) => x.id === docId)!;
    d.ownerId = FRIEND;
    d.ownerName = "Friend";
    d.ownerNodeId = FRIEND_NODE;
    d.visibility = "shared";
    d.grants = opts.grantMeWrite
      ? [{ id: "g_me", targetKind: "friend", targetId: snap.me.id, targetName: snap.me.name, access: "write" }]
      : [{ id: "g_me", targetKind: "friend", targetId: snap.me.id, targetName: snap.me.name, access: "read" }];
  });
}

describe("vault routes take identity from the trusted request context", () => {
  it("a self-reported actorUserId neither narrows nor widens search results", async () => {
    const { base, crud, json } = await boot();
    const mine = crud.createDoc({ title: "私有", kind: "doc", content: "统一托管引擎 私有段落" }).doc;
    const shared = crud.createDoc({ title: "共享", kind: "doc", content: "统一托管引擎 共享段落" }).doc;
    const q = encodeURIComponent("统一托管");
    const local = await json(await fetch(`${base}/api/docs/search?q=${q}`));
    const spoofed = await json(await fetch(`${base}/api/docs/search?q=${q}&actorUserId=${FRIEND}`));
    expect((local.body.hits as Array<{ docId: string }>).map((h) => h.docId).sort()).toEqual([mine.id, shared.id].sort());
    expect(spoofed.body.hits).toEqual(local.body.hits);
  });

  it("claiming to be the owner of a remote doc does not grant owner / write rights", async () => {
    const { srv, base, crud, json, post } = await boot();
    const doc = crud.createDoc({ title: "远端", kind: "doc", content: "one" }).doc;
    srv.store.mutate("tool:doc_edit", (snap) => {
      snap.docs.find((d) => d.id === doc.id)!.content = "two";
    });
    makeRemoteOwned(srv.store, doc.id);
    const first = srv.store.vault!.listVersions(doc.id).find((v) => v.seq === 1)!;

    const restore = await post(`/api/docs/${doc.id}/versions/${first.id}/restore`, { actorUserId: FRIEND });
    expectApprovalCard(restore);
    expect(srv.store.getSnapshot().docs.find((d) => d.id === doc.id)!.content).toBe("two");

    const pin = await json(
      await fetch(`${base}/api/docs/${doc.id}/versions/${first.id}?actorUserId=${FRIEND_NODE}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ pinned: true, actorUserId: FRIEND }),
      }),
    );
    expectApprovalCard(pin);
    expect(srv.store.vault!.getVersionMeta(doc.id, first.id)!.pinned).toBe(false);

    srv.store.mutate("doc_trashed_test", () => undefined);
    crud.deleteDoc(doc.id);
    const purge = await json(await fetch(`${base}/api/trash/${doc.id}?actorUserId=${FRIEND}`, { method: "DELETE" }));
    expectApprovalCard(purge);
    expect(srv.store.vault!.getTrashGroup(doc.id)).toHaveLength(1);
  });

  it("an explicit write grant to the local user allows restore; reads stay open", async () => {
    const { srv, base, crud, json, post } = await boot();
    const doc = crud.createDoc({ title: "授权", kind: "doc", content: "one" }).doc;
    srv.store.mutate("tool:doc_edit", (snap) => {
      snap.docs.find((d) => d.id === doc.id)!.content = "two";
    });
    makeRemoteOwned(srv.store, doc.id, { grantMeWrite: true });
    expect((await json(await fetch(`${base}/api/docs/${doc.id}/versions`))).body.ok).toBe(true);
    const first = srv.store.vault!.listVersions(doc.id).find((v) => v.seq === 1)!;
    const ok = await post(`/api/docs/${doc.id}/versions/${first.id}/restore`);
    expect(ok.body.ok).toBe(true);
    expect(srv.store.getSnapshot().docs.find((d) => d.id === doc.id)!.content).toBe("one");
  });

  it("per-hunk review decisions need write access on the target doc", async () => {
    const { srv, crud, post } = await boot();
    const doc = crud.createDoc({ title: "r", kind: "doc", content: "a\nb" }).doc;
    srv.store.mutate("tool:doc_edit", (snap) => {
      snap.docs.find((d) => d.id === doc.id)!.content = "a\nB";
      snap.reviewDiffs.unshift({
        id: "rev_acl",
        docId: doc.id,
        botId: snap.bots[0]?.id ?? "bot",
        botName: "Bot",
        title: "edit",
        beforeText: "a\nb",
        afterText: "a\nB",
        status: "pending",
        createdAt: Date.now(),
        hunks: [
          {
            id: "rev_acl:0",
            index: 0,
            anchor: { kind: "text", from: 0, to: 0, lineStart: 2, lineEnd: 2 },
            op: "replace",
            before: "b",
            after: "B",
            oldStart: 2,
            oldLines: 1,
            newStart: 2,
            newLines: 1,
            status: "pending",
          },
        ],
      } as never);
    });
    makeRemoteOwned(srv.store, doc.id);
    const denied = await post(`/api/reviews/rev_acl/hunks/rev_acl:0`, { decision: "reject", actorUserId: FRIEND });
    expectApprovalCard(denied);
    expect(srv.store.getSnapshot().docs.find((d) => d.id === doc.id)!.content).toBe("a\nB");
    makeRemoteOwned(srv.store, doc.id, { grantMeWrite: true });
    const granted = await post(`/api/reviews/rev_acl/hunks/rev_acl:0`, { decision: "reject" });
    expect(granted.body.ok).toBe(true);
  });
});

describe("trash operations authorize the whole affected group", () => {
  async function mixedGroup() {
    const ctx = await boot();
    const folder = ctx.crud.createDoc({ title: "我的文件夹", kind: "folder" }).doc;
    const own = ctx.crud.createDoc({ title: "我的子文档", kind: "doc", content: "mine", parentId: folder.id }).doc;
    const foreign = ctx.crud.createDoc({ title: "别人的子文档", kind: "doc", content: "theirs", parentId: folder.id }).doc;
    makeRemoteOwned(ctx.srv.store, foreign.id);
    ctx.crud.deleteDoc(folder.id, { deleteChildren: true });
    expect(ctx.srv.store.vault!.getTrashGroup(folder.id)).toHaveLength(3);
    return { ...ctx, folder, own, foreign };
  }

  it("purging a group that contains someone else's doc needs approval and deletes nothing", async () => {
    const { srv, base, folder, foreign, json } = await mixedGroup();
    const out = await json(await fetch(`${base}/api/trash/${folder.id}`, { method: "DELETE" }));
    expectApprovalCard(out);
    expect(String(out.body.message)).toContain(foreign.title);
    expect(srv.store.vault!.getTrashGroup(folder.id)).toHaveLength(3);
  });

  it("restoring the group through a doc I own still checks the foreign member", async () => {
    const { srv, own, foreign, post } = await mixedGroup();
    const out = await post(`/api/trash/${own.id}/restore`);
    expectApprovalCard(out);
    expect(String(out.body.message)).toContain(foreign.title);
    expect(srv.store.getSnapshot().docs.some((d) => d.id === own.id)).toBe(false);
    expect(srv.store.vault!.getTrashGroup(own.id)).toHaveLength(3);
  });

  it("an all-mine group restores and purges normally", async () => {
    const { srv, base, crud, json, post } = await boot();
    const folder = crud.createDoc({ title: "F", kind: "folder" }).doc;
    const child = crud.createDoc({ title: "c", kind: "doc", content: "x", parentId: folder.id }).doc;
    crud.deleteDoc(folder.id, { deleteChildren: true });
    expect((await post(`/api/trash/${child.id}/restore`)).body.ok).toBe(true);
    expect(srv.store.getSnapshot().docs.some((d) => d.id === child.id)).toBe(true);
    crud.deleteDoc(folder.id, { deleteChildren: true });
    expect((await json(await fetch(`${base}/api/trash/${folder.id}`, { method: "DELETE" }))).body.ok).toBe(true);
    expect(srv.store.vault!.getTrashGroup(folder.id)).toHaveLength(0);
  });
});

describe("authenticated non-local identities (P2P dispatch) still use checkFileAccess", () => {
  it("a friend actor needs a grant", async () => {
    const { srv, crud } = await boot();
    const doc = crud.createDoc({ title: "g", kind: "doc", content: "x" }).doc;
    const snap = srv.store.getSnapshot();
    const friend = resolveVaultActor(snap, FRIEND);
    expect(friend.isLocal).toBe(false);
    expect(evaluateDocAccess(snap, snap.docs.find((d) => d.id === doc.id)! as never, friend, "read").allowed).toBe(false);
    crud.patchDoc(doc.id, { visibility: "shared", grants: [{ id: "g_r", targetKind: "friend", targetId: FRIEND, targetName: "F", access: "read" }] });
    const snap2 = srv.store.getSnapshot();
    expect(evaluateDocAccess(snap2, snap2.docs.find((d) => d.id === doc.id)! as never, friend, "read").allowed).toBe(true);
    expect(evaluateDocAccess(snap2, snap2.docs.find((d) => d.id === doc.id)! as never, friend, "write").allowed).toBe(false);
  });
});
