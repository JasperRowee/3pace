import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Bot, FileContextCapsule } from "@3pace/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildDynamicTurnContext } from "../ai/runner.ts";
import { startThreePaceServer } from "../index.ts";

/**
 * Astra round 3 · Track 7 #3 — a retry re-posts the stored capsule with its ORIGINAL server stamp (plus the
 * retrier, who must also pass): a capsule that was denied stays denied, an unstamped capsule stays unreadable.
 */
const SECRET = "第七条 保密：违约金 9,999,999 元";
const POLICY = { allowedCallers: ["*"], allowChatAndRead: true, allowDocAndSheetWrite: true, allowShellExecution: false, allowMiniAppWrite: false, allowBrowserControl: false, exposeOwnerPrivateMemoryInGroups: false };

let dataDir: string;
let srv: Awaited<ReturnType<typeof startThreePaceServer>>;
beforeEach(async () => {
  process.env.THREE_PACE_TEST_MODE = "1";
  process.env.THREE_PACE_DEMO_SEED = "0";
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "tp-capsule-retry-"));
  srv = await startThreePaceServer({ port: 0, host: "127.0.0.1", dataDir });
  srv.store.mutate("seed", (snap) => {
    snap.docs.unshift({ id: "doc_md", kind: "doc", title: "内部备忘", ownerId: snap.me.id, content: SECRET, createdAt: 1, updatedAt: 1, grants: [], visibility: "private" } as never);
    snap.bots.push({ id: "bot_h", name: "h", ownerId: snap.me.id, dmThreadId: "th_dm_h", skillIds: [], callPolicy: POLICY, createdAt: 1 } as never);
    snap.threads.push({ id: "th_dm_h", kind: "bot_dm", title: "h", botId: "bot_h", targetId: "bot_h", createdAt: 1, updatedAt: 1 } as never);
    snap.messagesByThread.th_dm_h = [];
  });
});
afterEach(async () => {
  await srv.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

function storeUserMessage(capsule: FileContextCapsule) {
  srv.store.mutate("seed_msg", (snap) => {
    snap.messagesByThread.th_dm_h!.push({ id: "msg_orig", threadId: "th_dm_h", role: "user", kind: "text", text: "看看这段", senderUserId: snap.me.id, contextCapsule: capsule, createdAt: 1 } as never);
  });
}

async function retryAndContext(): Promise<{ readers: string[] | undefined; ctx: string }> {
  const res = await fetch(`${srv.baseUrl}/api/threads/th_dm_h/messages/msg_orig/retry`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
  expect(res.status).toBe(200);
  const snap = srv.store.getSnapshot();
  const msg = snap.messagesByThread.th_dm_h!.find((m) => m.role === "user" && m.contextCapsule?.targetId === "doc_md")!;
  const bot = snap.bots.find((b) => b.id === "bot_h") as Bot;
  return { readers: msg.contextCapsule!.authorizedReaders, ctx: buildDynamicTurnContext(snap, "th_dm_h", bot, false, msg.contextCapsule!, { includeHistory: false, requesterUserId: msg.senderFriendId || msg.senderUserId || snap.me.id }) };
}

describe("retry keeps the original capsule authority", () => {
  it("a capsule denied for its original sender stays denied after an HTTP retry (no excerpt in the prompt)", async () => {
    storeUserMessage({ targetKind: "doc", targetId: "doc_md", title: "x", authorizedReaders: ["fr_stranger"] } as FileContextCapsule);
    const { readers, ctx } = await retryAndContext();
    expect(readers).toContain("fr_stranger");
    expect(ctx).not.toContain("9,999,999");
  });

  it("an unstamped (legacy) capsule stays unreadable after a retry", async () => {
    storeUserMessage({ targetKind: "doc", targetId: "doc_md", title: "x" } as FileContextCapsule);
    const { readers, ctx } = await retryAndContext();
    expect(readers ?? []).toEqual([]);
    expect(ctx).not.toContain("9,999,999");
  });

  it("positive control: the owner's own stamped capsule is still read after a retry", async () => {
    const me = srv.store.getSnapshot().me.id;
    storeUserMessage({ targetKind: "doc", targetId: "doc_md", title: "x", authorizedReaders: [me] } as FileContextCapsule);
    const { ctx } = await retryAndContext();
    expect(ctx).toContain("9,999,999");
  });
});
