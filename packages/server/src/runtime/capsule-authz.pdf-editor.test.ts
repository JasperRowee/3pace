import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { toLegacyCapsule, type Bot, type EditorSelectionCapsule, type FileContextCapsule } from "@3pace/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildDynamicTurnContext } from "../ai/runner.ts";
import { postThreadMessage } from "../chat-engine.ts";
import { ThreePaceStore } from "../db.ts";
import { startThreePaceServer } from "../index.ts";
import { authorizeCapsuleRead } from "./capsule-authz.ts";

/**
 * Astra closing · Track 7 #3 (server) — a PDF / doc / local-file capsule is read only after the sender(s), the
 * executing bot and the target are all authorized. A denied capsule contributes a one-line notice and NOTHING else:
 * no excerpt, no doc body (legacy `[Attached Doc]` fallback), no local file read.
 */
const SECRET = "第七条 保密：违约金 9,999,999 元";
const ANNOTATIONS = JSON.stringify({ v: 1, kind: "pdf-annotations", items: [], note: "ANNOTATION-BODY-SECRET" });
const POLICY = { allowedCallers: ["*"], allowChatAndRead: true, allowDocAndSheetWrite: true, allowShellExecution: false, allowMiniAppWrite: false, allowBrowserControl: false, exposeOwnerPrivateMemoryInGroups: false };

let tmp: string;
const stores: ThreePaceStore[] = [];
beforeEach(() => {
  process.env.THREE_PACE_TEST_MODE = "1";
  process.env.THREE_PACE_DEMO_SEED = "0";
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "tp-capsule-authz-"));
});
afterEach(() => {
  vi.restoreAllMocks();
  for (const s of stores.splice(0)) s.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

function setup(opts: { allowRead?: boolean; mount?: string } = {}) {
  const store = new ThreePaceStore(path.join(tmp, "data"));
  stores.push(store);
  const bot = store.mutate("seed", (snap) => {
    const b = { id: "bot_pdf", name: "阅读 Bot", ownerId: snap.me.id, dmThreadId: "th_dm_bot_pdf", busy: false, skillIds: [], callPolicy: { ...POLICY, allowChatAndRead: opts.allowRead ?? true }, createdAt: 1 } as unknown as Bot;
    snap.bots.push(b);
    snap.threads.push({ id: b.dmThreadId, kind: "bot_dm", title: b.name, botId: b.id, targetId: b.id, createdAt: 1, updatedAt: 1 } as never);
    snap.messagesByThread[b.dmThreadId] = [];
    snap.docs.unshift({ id: "doc_pdf", kind: "pdf", title: "采购合同", ownerId: snap.me.id, content: ANNOTATIONS, createdAt: 1, updatedAt: 1, grants: [], visibility: "private" } as never);
    snap.docs.unshift({ id: "doc_md", kind: "doc", title: "内部备忘", ownerId: snap.me.id, content: `# 备忘\n${SECRET}`, createdAt: 1, updatedAt: 1, grants: [], visibility: "private" } as never);
    if (opts.mount) snap.mountedFolders = [{ id: "mnt_1", rootPath: opts.mount, name: "proj", createdAt: 1 } as never];
    return b;
  });
  return { store, bot };
}

const pdfCapsule = (): EditorSelectionCapsule => ({
  v: 1, editorKind: "file", targetId: "doc_pdf", source: "doc", title: "采购合同", baseVersionId: null,
  anchor: { kind: "file", relativePath: "contract.pdf#page=7", lineStart: 7, lineEnd: 7 },
  excerpt: `[P7]\n${SECRET}`, label: "P7",
});

const ctxOf = (store: ThreePaceStore, bot: Bot, cap: FileContextCapsule) =>
  // production passes the turn's resolved requester (the stored sender); the owner here
  buildDynamicTurnContext(store.getSnapshot(), bot.dmThreadId, bot, false, cap, { includeHistory: false, requesterUserId: store.getSnapshot().me.id });

function expectDeniedClean(ctx: string) {
  expect(ctx).toContain("未授权");
  expect(ctx).not.toContain("9,999,999");
  expect(ctx).not.toContain("ANNOTATION-BODY-SECRET");
  expect(ctx).not.toContain("[Attached Doc");
  expect(ctx).not.toContain("[Attached File");
}

describe("turn context · capsule authorization before any read", () => {
  it("an unstamped capsule (no server-derived readers) is never read — no excerpt, no legacy doc fallback", () => {
    const { store, bot } = setup();
    const cap = { ...toLegacyCapsule(pdfCapsule()), editor: pdfCapsule() } as FileContextCapsule;
    expectDeniedClean(ctxOf(store, bot, cap));
    expectDeniedClean(ctxOf(store, bot, { targetKind: "doc", targetId: "doc_md", title: "内部备忘" }));
  });

  it("a reader without access to the doc (forged / foreign sender) → denied, nothing from the doc enters context", () => {
    const { store, bot } = setup();
    const cap = { ...toLegacyCapsule(pdfCapsule()), editor: pdfCapsule(), authorizedReaders: [store.getSnapshot().me.id, "fr_stranger"] } as FileContextCapsule;
    expectDeniedClean(ctxOf(store, bot, cap));
    expectDeniedClean(ctxOf(store, bot, { targetKind: "doc", targetId: "doc_md", title: "x", authorizedReaders: ["fr_stranger"] }));
  });

  it("a bot whose call policy forbids reading → denied even for the owner", () => {
    const { store, bot } = setup({ allowRead: false });
    const me = store.getSnapshot().me.id;
    expectDeniedClean(ctxOf(store, bot, { ...toLegacyCapsule(pdfCapsule()), editor: pdfCapsule(), authorizedReaders: [me] } as FileContextCapsule));
    expectDeniedClean(ctxOf(store, bot, { targetKind: "doc", targetId: "doc_md", title: "x", authorizedReaders: [me] }));
  });

  it("owner + readable bot → the PDF contract with the approved excerpt", () => {
    const { store, bot } = setup();
    const ctx = ctxOf(store, bot, { ...toLegacyCapsule(pdfCapsule()), editor: pdfCapsule(), authorizedReaders: [store.getSnapshot().me.id] } as FileContextCapsule);
    expect(ctx).toContain("[PDF 选区");
    expect(ctx).toContain("9,999,999");
  });

  it("local paths: only the owner, only inside a mounted folder, never a sensitive path — denied paths are never opened", () => {
    const mount = path.join(tmp, "mnt");
    fs.mkdirSync(mount);
    fs.writeFileSync(path.join(mount, "ok.txt"), "MOUNTED-OK");
    const outside = path.join(tmp, "outside.txt");
    fs.writeFileSync(outside, `OUTSIDE ${SECRET}`);
    fs.symlinkSync(outside, path.join(mount, "escape.txt"));
    const { store, bot } = setup({ mount });
    const me = store.getSnapshot().me.id;
    const spy = vi.spyOn(fs, "readFileSync");
    const local = (p: string, readers: string[]) => ({ targetKind: "local_file", targetId: p, title: path.basename(p), authorizedReaders: readers }) as FileContextCapsule;
    for (const p of [outside, path.join(mount, "escape.txt"), "mnt/ok.txt", path.join(mount, "..", "outside.txt")]) {
      expectDeniedClean(ctxOf(store, bot, local(p, [me])));
    }
    expectDeniedClean(ctxOf(store, bot, local(path.join(mount, "ok.txt"), [me, "fr_stranger"])));
    expect(spy.mock.calls.filter((c) => String(c[0]).includes("outside.txt"))).toHaveLength(0);
    expect(ctxOf(store, bot, local(path.join(mount, "ok.txt"), [me]))).toContain("MOUNTED-OK");
  });

  it("authorizeCapsuleRead is a pure, fail-closed decision", () => {
    const { store, bot } = setup();
    const snap = store.getSnapshot();
    expect(authorizeCapsuleRead(snap, null, { readers: [snap.me.id], bot }).ok).toBe(false);
    expect(authorizeCapsuleRead(snap, { targetKind: "doc", targetId: "doc_missing", title: "" }, { readers: [snap.me.id], bot }).ok).toBe(false);
    expect(authorizeCapsuleRead(snap, { targetKind: "doc", targetId: "doc_md", title: "" }, { readers: [], bot }).ok).toBe(false);
    expect(authorizeCapsuleRead(snap, { targetKind: "doc", targetId: "doc_md", title: "" }, { readers: [snap.me.id], bot }).ok).toBe(true);
  });
});

describe("intake · readers are stamped by the server, never taken from the request", () => {
  it("postThreadMessage discards a client-sent authorizedReaders stamp and stamps the trusted sender", async () => {
    const { store, bot } = setup();
    const me = store.getSnapshot().me.id;
    let ctx = "";
    await new Promise<void>((resolve) => {
      postThreadMessage(
        store,
        bot.dmThreadId,
        { text: "q", contextCapsule: { ...toLegacyCapsule(pdfCapsule()), authorizedReaders: ["fr_forged"] } as never, contextCapsules: [pdfCapsule()] },
        { customRunner: async (c) => { ctx = c.dynamicContext ?? ""; resolve(); return "ok"; }, capsuleReaders: [me] },
      );
    });
    const userMsg = store.getSnapshot().messagesByThread[bot.dmThreadId]!.find((m) => m.role === "user")!;
    expect(userMsg.contextCapsule?.authorizedReaders).toEqual([me]);
    expect(ctx).toContain("9,999,999");
  });

  it("HTTP: a forged body senderUserId is added as a reader (both must pass) — the stranger cannot read via the owner's loopback", async () => {
    const dataDir = path.join(tmp, "srv");
    const srv = await startThreePaceServer({ port: 0, host: "127.0.0.1", dataDir });
    try {
      const me = srv.store.getSnapshot().me.id;
      srv.store.mutate("seed", (snap) => {
        snap.docs.unshift({ id: "doc_md", kind: "doc", title: "内部备忘", ownerId: snap.me.id, content: SECRET, createdAt: 1, updatedAt: 1, grants: [], visibility: "private" } as never);
        snap.bots.push({ id: "bot_h", name: "h", ownerId: snap.me.id, dmThreadId: "th_dm_h", skillIds: [], callPolicy: POLICY, createdAt: 1 } as never);
        snap.threads.push({ id: "th_dm_h", kind: "bot_dm", title: "h", botId: "bot_h", targetId: "bot_h", createdAt: 1, updatedAt: 1 } as never);
        snap.messagesByThread.th_dm_h = [];
      });
      const threadId = "th_dm_h";
      const res = await fetch(`${srv.baseUrl}/api/threads/${threadId}/messages`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: "q", senderUserId: "fr_stranger", contextCapsule: { targetKind: "doc", targetId: "doc_md", title: "x", authorizedReaders: ["fr_stranger_forged"] } }),
      });
      expect(res.status).toBe(200);
      const msg = srv.store.getSnapshot().messagesByThread[threadId]!.find((m) => m.contextCapsule?.targetId === "doc_md")!;
      // merged with Track 1 (Astra round 2): a body sender claim is ignored entirely — the message is attributed to
      // the authenticated actor and the forged id never becomes a reader
      expect(msg.senderUserId).toBe(me);
      expect(msg.contextCapsule!.authorizedReaders).toEqual([me]);
      expect(msg.contextCapsule!.authorizedReaders).not.toContain("fr_stranger");
      const bot = srv.store.getSnapshot().bots.find((b) => b.id === "bot_h")!;
      // the stranger as turn requester still cannot read (stamped readers AND requester must pass)
      const ctx = buildDynamicTurnContext(srv.store.getSnapshot(), threadId, bot, false, msg.contextCapsule!, { includeHistory: false, requesterUserId: "fr_stranger" });
      expect(ctx).not.toContain("9,999,999");
    } finally {
      await srv.close();
    }
  });
});
