import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Bot, FileContextCapsule, Message } from "@3pace/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { setBotRunnerOverrideForTests } from "../chat-engine.ts";
import { handleAssetAndStudioMutations } from "../crud-studio.ts";
import { type RunningThreePaceServer, startThreePaceServer } from "../index.ts";

/**
 * Astra round 3 · Track 1 #1 — the HTTP retry entry keeps the ORIGINAL capsule authorization and checks the
 * authenticated retrier too; a stored capsule without a server stamp is never read after a retry.
 */
let dir: string;
let srv: RunningThreePaceServer;
const POLICY = { allowedCallers: ["*"], allowChatAndRead: true, allowDocAndSheetWrite: false, allowShellExecution: false, allowMiniAppWrite: false, allowBrowserControl: false, exposeOwnerPrivateMemoryInGroups: false };
beforeEach(async () => {
  process.env.THREE_PACE_TEST_MODE = "1";
  process.env.THREE_PACE_DEMO_SEED = "0";
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "tp-capsule-retry-"));
  srv = await startThreePaceServer({ port: 0, host: "127.0.0.1", dataDir: dir });
  srv.server.prependListener("request", (req: import("node:http").IncomingMessage) => {
    const ip = req.headers["x-test-lan-ip"];
    if (typeof ip === "string") Object.defineProperty(req.socket, "remoteAddress", { value: ip, configurable: true });
  });
  srv.store.mutate("seed", (snap) => {
    snap.bots.push({ id: "bot_r", name: "bot_r", ownerId: snap.me.id, dmThreadId: "th_dm_r", busy: false, skillIds: [], engine: "claude", model: "claude-sonnet-4-5", callPolicy: POLICY, createdAt: 1 } as unknown as Bot);
    snap.threads.push({ id: "th_dm_r", kind: "bot_dm", title: "bot_r", botId: "bot_r", createdAt: 1, updatedAt: 1 } as never);
    snap.friends.push({ id: "fr_peer", name: "Peer", dmThreadId: "th_fr_peer", status: "online" } as never);
    snap.messagesByThread.th_dm_r = [];
  });
});
afterEach(async () => {
  setBotRunnerOverrideForTests(null);
  await srv.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

function storeUserMessage(capsule: FileContextCapsule): string {
  const id = `msg_r_${Math.random().toString(36).slice(2, 8)}`;
  srv.store.mutate("seed_msg", (snap) => {
    snap.messagesByThread.th_dm_r!.push({ id, threadId: "th_dm_r", role: "user", senderUserId: snap.me.id, senderName: "me", kind: "text", text: "改写这段", replyToId: null, contextCapsule: capsule, createdAt: Date.now() } as Message);
  });
  return id;
}

async function retryAndCapture(messageId: string, headers: Record<string, string> = {}): Promise<string> {
  let prompt = "";
  const done = new Promise<void>((resolve) => {
    setBotRunnerOverrideForTests(async (ctx) => {
      prompt = `${ctx.systemContext}\n${ctx.dynamicContext ?? ""}\n${ctx.userPrompt}`;
      resolve();
      return "ok";
    });
  });
  const res = await fetch(`${srv.baseUrl}/api/threads/th_dm_r/messages/${messageId}/retry`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify({}),
  });
  expect(res.status).toBe(200);
  await Promise.race([done, new Promise((_, rej) => setTimeout(() => rej(new Error("turn timeout")), 8000))]);
  return prompt;
}

const docWith = (content: string) => handleAssetAndStudioMutations(srv.store).createDoc({ title: "方案", kind: "doc", content }).doc;

describe("HTTP retry · capsule authorization", () => {
  it("a stored capsule WITHOUT a server stamp is not read after retry (never re-stamped as the local owner)", async () => {
    const doc = docWith("UNSTAMPED-SELECTION-TEXT");
    const id = storeUserMessage({ targetKind: "doc", targetId: doc.id, title: "方案" } as FileContextCapsule);
    const prompt = await retryAndCapture(id);
    expect(prompt).not.toContain("UNSTAMPED-SELECTION-TEXT");
  });

  it("the original readers are preserved: a capsule stamped for a peer without access stays unread when the owner retries", async () => {
    const doc = docWith("PEER-DENIED-SELECTION-TEXT");
    const id = storeUserMessage({ targetKind: "doc", targetId: doc.id, title: "方案", authorizedReaders: ["fr_peer"] } as FileContextCapsule);
    const prompt = await retryAndCapture(id);
    expect(prompt).not.toContain("PEER-DENIED-SELECTION-TEXT");
  });

  it("an owner-stamped capsule retried by the authenticated owner is still read", async () => {
    const doc = docWith("OWNER-SELECTION-TEXT");
    const me = srv.store.getSnapshotReadOnly().me.id;
    const id = storeUserMessage({ targetKind: "doc", targetId: doc.id, title: "方案", authorizedReaders: [me] } as FileContextCapsule);
    const prompt = await retryAndCapture(id);
    expect(prompt).toContain("OWNER-SELECTION-TEXT");
  });

  it("the retrier is checked too: an owner-stamped capsule retried from an unpaired LAN device is not read", async () => {
    const doc = docWith("LAN-RETRY-SELECTION-TEXT");
    const me = srv.store.getSnapshotReadOnly().me.id;
    const id = storeUserMessage({ targetKind: "doc", targetId: doc.id, title: "方案", authorizedReaders: [me] } as FileContextCapsule);
    const prompt = await retryAndCapture(id, { "x-test-lan-ip": "192.168.1.77" }).catch(() => "");
    expect(prompt).not.toContain("LAN-RETRY-SELECTION-TEXT");
  });
});
