import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AppBootstrapSnapshot, Bot, FileContextCapsule, Message } from "@3pace/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { dispatchIncomingPeerMessageToLocalBots, postThreadMessage } from "../chat-engine.ts";
import { handleAssetAndStudioMutations } from "../crud-studio.ts";
import { ThreePaceStore } from "../db.ts";
import { type RunningThreePaceServer, startThreePaceServer } from "../index.ts";
import { capsuleReadersForRequest } from "../routes.ts";
import { stampPeerCapsule } from "../tool-doc-ops.ts";

/**
 * Astra closing #1 — capsule read authority never comes from client-supplied identity.
 *  - The HTTP message route derives it from the authenticated request (resolveRequestActor) AND the claimed sender:
 *    BOTH must be able to read, so a forged `senderUserId` can only narrow access, never widen it; untrusted callers
 *    get nothing.
 *  - A server-owned stamp (`authorizedReaders`) travels with the capsule; client / peer supplied stamps are dropped.
 *  - P2P messages are stamped with the verified peer identity.
 *  - Selection text never reaches the prompt unless the server-side read check passes.
 */
const tempDirs: string[] = [];
const stores: ThreePaceStore[] = [];
const servers: RunningThreePaceServer[] = [];
beforeEach(() => {
  process.env.THREE_PACE_TEST_MODE = "1";
  process.env.THREE_PACE_DEMO_SEED = "0";
});
afterEach(async () => {
  for (const s of servers.splice(0)) await s.close();
  for (const s of stores.splice(0)) s.close();
  for (const d of tempDirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

const POLICY = { allowedCallers: ["*"], allowChatAndRead: true, allowDocAndSheetWrite: true, allowShellExecution: false, allowMiniAppWrite: false, allowBrowserControl: false, exposeOwnerPrivateMemoryInGroups: false };

function setup(policy: Partial<typeof POLICY> = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tp-cap-ident-"));
  tempDirs.push(dir);
  const store = new ThreePaceStore(dir);
  stores.push(store);
  const b = { id: "bot_id", name: "Bot", ownerId: "", dmThreadId: "th_dm_bot_id", busy: false, skillIds: [], callPolicy: { ...POLICY, ...policy }, createdAt: Date.now() } as unknown as Bot;
  store.mutate("seed", (snap) => {
    snap.bots.push({ ...b, ownerId: snap.me.id });
    snap.threads.push({ id: b.dmThreadId, kind: "bot_dm", title: b.name, botId: b.id, createdAt: Date.now(), updatedAt: Date.now() } as never);
    snap.messagesByThread[b.dmThreadId] = [];
  });
  const doc = handleAssetAndStudioMutations(store).createDoc({ title: "私有方案", kind: "doc", content: "# 私有\n\nPRIVATE-SELECTION-TEXT\n" }).doc;
  return { store, bot: b, doc };
}

function capsule(docId: string, extra: Record<string, unknown> = {}): FileContextCapsule {
  return { targetKind: "doc", targetId: docId, title: "私有方案", ...extra } as FileContextCapsule;
}

async function promptOf(store: ThreePaceStore, b: Bot, body: Parameters<typeof postThreadMessage>[2], readers?: string[]) {
  let text = "";
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("turn timeout")), 8000);
    postThreadMessage(store, b.dmThreadId, body, {
      ...(readers ? { capsuleReaders: readers } : {}),
      customRunner: async (ctx) => {
        text = `${ctx.systemContext}\n${ctx.dynamicContext ?? ""}\n${ctx.userPrompt}`;
        clearTimeout(timer);
        resolve();
        return "ok";
      },
    });
  });
  return text;
}

describe("capsule read authority · route identity", () => {
  it("capsuleReadersForRequest: authenticated actor + claimed sender; untrusted callers are never 'me'", () => {
    const snap = { me: { id: "u_me" } } as AppBootstrapSnapshot;
    expect(capsuleReadersForRequest(snap, { id: "u_me", isLocal: true }, {})).toEqual(["u_me"]);
    // a body claim is ignored entirely (round 2): the authenticated actor is the only reader
    expect(capsuleReadersForRequest(snap, { id: "u_me", isLocal: true }, { senderUserId: "fr_sam" })).toEqual(["u_me"]);
    expect(capsuleReadersForRequest(snap, { id: "untrusted:lan", isLocal: false, untrusted: true }, {})).toEqual(["untrusted:lan"]);
    expect(capsuleReadersForRequest(snap, { id: "untrusted:lan", isLocal: false, untrusted: true }, { senderUserId: "u_me" })).toEqual(["untrusted:lan"]);
  });

  it("HTTP: a client-forged stamp is dropped and replaced by the server stamp", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tp-cap-route-"));
    tempDirs.push(dir);
    const srv = await startThreePaceServer({ port: 0, dataDir: dir });
    servers.push(srv);
    srv.store.mutate("seed_thread", (snap) => {
      snap.threads.push({ id: "th_route_probe", kind: "friend_dm", title: "probe", targetId: "fr_forged", createdAt: Date.now(), updatedAt: Date.now() } as never);
      snap.messagesByThread.th_route_probe = [];
    });
    const doc = handleAssetAndStudioMutations(srv.store).createDoc({ title: "x", kind: "doc", content: "body" }).doc;
    const me = srv.store.getSnapshotReadOnly().me.id;
    const post = await fetch(`${srv.baseUrl}/api/messages`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        threadId: "th_route_probe",
        senderUserId: "fr_forged",
        text: "probe",
        contextCapsule: { targetKind: "doc", targetId: doc.id, title: "x", authorizedReaders: [me] },
      }),
    });
    expect(post.status).toBe(200);
    const stored = srv.store.getSnapshotReadOnly().messagesByThread.th_route_probe!.find((m) => m.text === "probe")!;
    expect(stored.contextCapsule?.authorizedReaders).toEqual([me]);
    expect(stored.senderUserId).toBe(me);
  });
});

describe("capsule read authority · prompt never carries unauthorised selection text", () => {
  it("forged senderUserId of someone without access: nothing from the doc reaches the prompt", async () => {
    const { store, bot: b, doc } = setup();
    const text = await promptOf(store, b, { text: "改写选区", senderUserId: "fr_other", contextCapsule: capsule(doc.id) }, ["u_me", "fr_other"].map((x) => (x === "u_me" ? store.getSnapshotReadOnly().me.id : x)));
    expect(text).not.toContain("PRIVATE-SELECTION-TEXT");
  });

  it("a forged stamp inside the body capsule is ignored (server readers win)", async () => {
    const { store, bot: b, doc } = setup();
    const me = store.getSnapshotReadOnly().me.id;
    const text = await promptOf(store, b, { text: "改写选区", contextCapsule: capsule(doc.id, { authorizedReaders: [me] }) }, ["untrusted:lan"]);
    expect(text).not.toContain("PRIVATE-SELECTION-TEXT");
  });

  it("bot without read permission: selection text never reaches the prompt", async () => {
    const { store, bot: b, doc } = setup({ allowChatAndRead: false });
    const text = await promptOf(store, b, { text: "改写选区", contextCapsule: capsule(doc.id) });
    expect(text).not.toContain("PRIVATE-SELECTION-TEXT");
  });

  it("authorised owner request still gets the content (positive control)", async () => {
    const { store, bot: b, doc } = setup();
    const text = await promptOf(store, b, { text: "改写选区", contextCapsule: capsule(doc.id) }, [store.getSnapshotReadOnly().me.id]);
    expect(text).toContain("PRIVATE-SELECTION-TEXT");
  });

  it("P2P: the peer's forged stamp is replaced by the verified peer identity", () => {
    const { store, doc } = setup();
    const me = store.getSnapshotReadOnly().me.id;
    const msg = {
      id: "m_peer", threadId: "th_none", role: "user", senderFriendId: "fr_peer", isRemoteFriend: true, kind: "text", text: "@Bot 看看",
      contextCapsule: capsule(doc.id, { authorizedReaders: [me] }), createdAt: Date.now(),
    } as unknown as Message;
    dispatchIncomingPeerMessageToLocalBots(store, "th_none", msg);
    expect(msg.contextCapsule?.authorizedReaders).toEqual(["fr_peer"]);
  });

  it("P2P storage stamp (sync): peer-sent readers / head are discarded, only the verified peer remains", () => {
    const out = stampPeerCapsule({ targetKind: "doc", targetId: "d", title: "t", authorizedReaders: ["u_me"], serverHeadVersionId: "v9" }, "fr_peer");
    expect(out).toEqual({ targetKind: "doc", targetId: "d", title: "t", authorizedReaders: ["fr_peer"] });
  });

  it("internal re-post (regenerate) keeps the ORIGINAL stamp: a friend's capsule never becomes the owner's", async () => {
    const { store, bot: b, doc } = setup();
    const me = store.getSnapshotReadOnly().me.id;
    const text = await promptOf(store, b, { text: "重新生成", contextCapsule: capsule(doc.id, { authorizedReaders: [me, "fr_other"] }) });
    expect(text).not.toContain("PRIVATE-SELECTION-TEXT");
  });
});
