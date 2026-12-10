import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AppBootstrapSnapshot, Bot } from "@3pace/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { handleAssetAndStudioMutations } from "../crud-studio.ts";
import { type RunningThreePaceServer, startThreePaceServer } from "../index.ts";
import { capsuleReadersForRequest, messageSenderForRequest } from "../routes.ts";
import { setBotRunnerOverrideForTests } from "../chat-engine.ts";

/**
 * Astra closing #1 (round 2): the HTTP message route derives the message SENDER (attribution + capsule read
 * authority) from the authenticated request only. A body `senderUserId` / `senderName` is ignored; P2P traffic
 * is attributed by the transport-verified peer identity in the P2P path, never via this route.
 */
let dir: string;
let srv: RunningThreePaceServer;
beforeEach(async () => {
  process.env.THREE_PACE_TEST_MODE = "1";
  process.env.THREE_PACE_DEMO_SEED = "0";
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "tp-http-sender-"));
  srv = await startThreePaceServer({ port: 0, host: "127.0.0.1", dataDir: dir });
});
afterEach(async () => {
  setBotRunnerOverrideForTests?.(null);
  await srv.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

const POLICY = { allowedCallers: ["*"], allowChatAndRead: true, allowDocAndSheetWrite: false, allowShellExecution: false, allowMiniAppWrite: false, allowBrowserControl: false, exposeOwnerPrivateMemoryInGroups: false };

function seedBot(id: string, policy: Partial<typeof POLICY> = {}): Bot {
  const b = { id, name: id, ownerId: "", dmThreadId: `th_dm_${id}`, busy: false, skillIds: [], engine: "claude", model: "claude-sonnet-4-5", callPolicy: { ...POLICY, ...policy }, createdAt: Date.now() } as unknown as Bot;
  srv.store.mutate("seed_bot", (snap) => {
    snap.bots.push({ ...b, ownerId: snap.me.id });
    snap.threads.push({ id: b.dmThreadId, kind: "bot_dm", title: b.name, botId: b.id, createdAt: Date.now(), updatedAt: Date.now() } as never);
    snap.messagesByThread[b.dmThreadId] = [];
  });
  return b;
}

async function postAndCapture(b: Bot, payload: Record<string, unknown>) {
  let prompt = "";
  const done = new Promise<void>((resolve) => {
    setBotRunnerOverrideForTests!(async (ctx) => {
      prompt = `${ctx.systemContext}\n${ctx.dynamicContext ?? ""}\n${ctx.userPrompt}`;
      resolve();
      return "ok";
    });
  });
  const res = await fetch(`${srv.baseUrl}/api/threads/${b.dmThreadId}/messages`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  expect(res.status).toBe(200);
  await Promise.race([done, new Promise((_, rej) => setTimeout(() => rej(new Error("turn timeout")), 8000))]);
  const stored = srv.store.getSnapshotReadOnly().messagesByThread[b.dmThreadId]!.find((m) => m.role === "user" && m.text === payload.text)!;
  return { prompt, stored };
}

describe("HTTP message route · sender comes from the authenticated request", () => {
  it("helpers: the sender / readers are the authenticated actor; body claims are ignored; untrusted is never 'me'", () => {
    const snap = { me: { id: "u_me", name: "Me" }, friends: [] } as unknown as AppBootstrapSnapshot;
    expect(messageSenderForRequest(snap, { id: "u_me", isLocal: true })).toEqual({ senderUserId: "u_me", senderName: "Me" });
    expect(messageSenderForRequest(snap, { id: "untrusted:lan_unpaired", isLocal: false, untrusted: true })).toMatchObject({ senderUserId: "untrusted:lan_unpaired" });
    expect(capsuleReadersForRequest(snap, { id: "u_me", isLocal: true }, { senderUserId: "fr_sam" })).toEqual(["u_me"]);
    expect(capsuleReadersForRequest(snap, { id: "untrusted:lan", isLocal: false, untrusted: true }, { senderUserId: "u_me" })).toEqual(["untrusted:lan"]);
  });

  it("forged senderUserId / senderName: stored attribution and capsule stamp are the authenticated sender", async () => {
    const b = seedBot("bot_ok");
    const doc = handleAssetAndStudioMutations(srv.store).createDoc({ title: "方案", kind: "doc", content: "OWNER-SELECTION-TEXT" }).doc;
    const me = srv.store.getSnapshotReadOnly().me;
    const { stored, prompt } = await postAndCapture(b, {
      text: "改写选区 A",
      senderUserId: "fr_forged",
      senderName: "冒名者",
      contextCapsule: { targetKind: "doc", targetId: doc.id, title: "方案", authorizedReaders: ["fr_forged"] },
    });
    expect(stored.senderUserId).toBe(me.id);
    expect(stored.senderName).not.toBe("冒名者");
    expect(stored.contextCapsule?.authorizedReaders).toEqual([me.id]);
    // the authenticated owner may read → the server reads the original text after authorization
    expect(prompt).toContain("OWNER-SELECTION-TEXT");
  });

  it("bot without doc read permission: the selection text never reaches the prompt over real HTTP", async () => {
    const b = seedBot("bot_noread", { allowChatAndRead: false });
    const doc = handleAssetAndStudioMutations(srv.store).createDoc({ title: "方案", kind: "doc", content: "NOREAD-SELECTION-TEXT" }).doc;
    const { prompt } = await postAndCapture(b, {
      text: "改写选区 B",
      contextCapsule: { targetKind: "doc", targetId: doc.id, title: "方案", selectionText: "NOREAD-SELECTION-TEXT" },
    });
    expect(prompt).not.toContain("NOREAD-SELECTION-TEXT");
  });
});
