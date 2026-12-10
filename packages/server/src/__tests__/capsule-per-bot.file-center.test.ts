import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Bot, EditorSelectionCapsule, Message } from "@3pace/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startThreadAiRun } from "../ai/runner.ts";
import { type RunningThreePaceServer, startThreePaceServer } from "../index.ts";

/**
 * Astra round 3 · Track 9 #3 — capsules are authorized per EXECUTING bot (not once per turn), the HTTP sender is
 * the authenticated caller, the denial notice is a count, and project shared specs are re-checked for read access
 * before injection. Denied targets leave no identifier in the stored body or in any execution input.
 */
let dataDir: string;
let srv: RunningThreePaceServer;
const policy = (read: boolean) => ({
  allowedCallers: ["*"], allowChatAndRead: read, allowDocAndSheetWrite: false, allowShellExecution: false,
  allowMiniAppWrite: false, allowBrowserControl: false, exposeOwnerPrivateMemoryInGroups: false,
});

beforeEach(async () => {
  process.env.THREE_PACE_TEST_MODE = "1";
  process.env.THREE_PACE_DEMO_SEED = "0";
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "tp-capsule-bot-"));
  srv = await startThreePaceServer({ port: 0, host: "127.0.0.1", dataDir });
  srv.store.mutate("seed", (snap) => {
    const mk = (id: string, name: string, read: boolean) =>
      ({ id, name, ownerId: snap.me.id, dmThreadId: `th_dm_${id}`, busy: false, skillIds: [], createdAt: Date.now(), callPolicy: policy(read) }) as never;
    snap.bots.push(mk("bot_reader", "读者 Bot", true), mk("bot_blind", "盲 Bot", false));
    snap.friends.push({ id: "fr_remote", name: "Remote", dmThreadId: "th_fr_remote", status: "online" } as never);
    snap.groups.push({ id: "grp_cap", name: "胶囊群", threadId: "th_grp_cap", memberFriendIds: ["fr_remote"], memberBotIds: ["bot_reader", "bot_blind"], createdAt: Date.now() } as never);
    snap.threads.push({ id: "th_grp_cap", kind: "group", targetId: "grp_cap", title: "胶囊群", createdAt: Date.now(), updatedAt: Date.now() } as never);
    snap.messagesByThread.th_grp_cap = [];
    const base = { kind: "doc", ownerId: snap.me.id, parentId: null, createdAt: Date.now(), updatedAt: Date.now() };
    snap.docs.push({ ...base, id: "doc_secret_cap", title: "绝密路线图", content: "SECRET-BODY", visibility: "private", grants: [] } as never);
    // group-scoped "spec" docs: one the remote member may read, one private to the owner
    snap.docs.push({ ...base, id: "doc_spec_ok", groupId: "grp_cap", pinned: true, title: "共享设计规范", content: "SPEC-SHARED-BODY", visibility: "shared", grants: [{ targetKind: "friend", targetId: "fr_remote", access: "read" }] } as never);
    snap.docs.push({ ...base, id: "doc_spec_private", groupId: "grp_cap", pinned: true, title: "私有规范草稿", content: "SPEC-PRIVATE-BODY", visibility: "private", grants: [] } as never);
  });
});
afterEach(async () => {
  await srv.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

const capsule: EditorSelectionCapsule = {
  v: 1, editorKind: "file", targetId: "doc_secret_cap", source: "doc", title: "绝密路线图", baseVersionId: null,
  anchor: { kind: "file", relativePath: "绝密路线图" }, excerpt: "", label: "绝密路线图",
} as EditorSelectionCapsule;

/** Runs one bot on the turn and returns everything that bot's runner received. */
function runBot(botId: string, userMsg: Message): Promise<{ input: string; placeholder: Message }> {
  const bot = srv.store.getSnapshotReadOnly().bots.find((b) => b.id === botId) as Bot;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("run timeout")), 8000);
    let placeholder: Message | null = null;
    placeholder = startThreadAiRun(srv.store, {
      threadId: "th_grp_cap", bot, userMsg, isGroup: true, allowConcurrentInThread: true,
      contextCapsule: { targetKind: "doc", targetId: "doc_secret_cap", title: "绝密路线图" } as never,
      customRunner: async (ctx) => {
        clearTimeout(timer);
        const input = [ctx.userPrompt, ctx.systemContext, ctx.dynamicContext ?? ""].join("\n---\n");
        queueMicrotask(() => resolve({ input, placeholder: placeholder! }));
        return "ok";
      },
    });
  });
}

function capsuleMessage(senderUserId: string): Message {
  const msg = {
    id: `msg_cap_${senderUserId}`, threadId: "th_grp_cap", role: "user", senderUserId, senderName: senderUserId, kind: "text",
    text: "看看附带的文件", replyToId: null, contextCapsules: [capsule], createdAt: Date.now(),
  } as Message;
  srv.store.mutate("seed_msg", (snap) => { (snap.messagesByThread.th_grp_cap ??= []).push(msg); });
  return msg;
}

describe("capsules · per executing bot", () => {
  it("bots on the same turn with different read policies: only the reader sees the target; denial is a count", async () => {
    const msg = capsuleMessage(srv.store.getSnapshotReadOnly().me.id);
    const reader = await runBot("bot_reader", msg);
    const blind = await runBot("bot_blind", msg);

    expect(reader.input).toContain("docId=doc_secret_cap");
    expect(blind.input).not.toContain("doc_secret_cap");
    expect(blind.input).not.toContain("绝密路线图");
    expect(blind.input).not.toContain("SECRET-BODY");
    expect(blind.input).toContain("已排除 1 个附带文件");
    expect(blind.placeholder.contextCapsule ?? null).toBeNull();
  });

  it("a remote sender without access: no bot gets the target, even a bot that may read", async () => {
    const msg = capsuleMessage("fr_remote");
    const reader = await runBot("bot_reader", msg);
    expect(reader.input).not.toContain("doc_secret_cap");
    expect(reader.input).not.toContain("绝密路线图");
    expect(reader.input).toContain("已排除 1 个附带文件");
  });
});

describe("capsules · trusted HTTP sender", () => {
  it("a body senderUserId / senderName is ignored; the stored message carries the authenticated caller", async () => {
    const res = await fetch(`${srv.baseUrl}/api/threads/th_grp_cap/messages`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "普通消息 doc_secret_cap", senderUserId: "fr_remote", senderName: "冒名", contextCapsules: [capsule] }),
    });
    const out = (await res.json()) as { ok: boolean; message?: Message };
    const me = srv.store.getSnapshotReadOnly().me;
    expect(out.message?.senderUserId).toBe(me.id);
    expect(out.message?.senderName).not.toBe("冒名");
    const stored = srv.store.getSnapshotReadOnly().messagesByThread.th_grp_cap?.find((m) => m.id === out.message?.id);
    expect(stored?.senderUserId).toBe(me.id);
    expect(stored?.text ?? "").not.toContain("doc_secret_cap");
  });
});

describe("project shared specs · read re-check before injection", () => {
  it("a candidate spec doc the thread audience cannot read is not injected", async () => {
    const msg = capsuleMessage(srv.store.getSnapshotReadOnly().me.id);
    const { input } = await runBot("bot_reader", msg);
    expect(input).toContain("SPEC-SHARED-BODY");
    expect(input).not.toContain("SPEC-PRIVATE-BODY");
    expect(input).not.toContain("私有规范草稿");
  });

  it("a bot without read policy gets no project spec docs at all", async () => {
    const msg = capsuleMessage(srv.store.getSnapshotReadOnly().me.id);
    const { input } = await runBot("bot_blind", msg);
    expect(input).not.toContain("SPEC-SHARED-BODY");
    expect(input).not.toContain("SPEC-PRIVATE-BODY");
  });
});

/** Starts a NON-concurrent run whose runner stays busy until aborted (so the next turn soft-steers into it). */
function startBusy(botId: string, userMsg: Message): Promise<string> {
  const bot = srv.store.getSnapshotReadOnly().bots.find((b) => b.id === botId) as Bot;
  return new Promise((resolve) => {
    startThreadAiRun(srv.store, {
      threadId: "th_grp_cap", bot, userMsg, isGroup: true,
      customRunner: (ctx) => {
        resolve([ctx.userPrompt, ctx.systemContext, ctx.dynamicContext ?? ""].join("\n---\n"));
        return new Promise<string>((done) => ctx.signal.addEventListener("abort", () => done("")));
      },
    });
  });
}
function runNonConcurrent(botId: string, userMsg: Message): Promise<string> {
  const bot = srv.store.getSnapshotReadOnly().bots.find((b) => b.id === botId) as Bot;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("run timeout")), 8000);
    startThreadAiRun(srv.store, {
      threadId: "th_grp_cap", bot, userMsg, isGroup: true,
      customRunner: async (ctx) => {
        clearTimeout(timer);
        resolve([ctx.userPrompt, ctx.systemContext, ctx.dynamicContext ?? ""].join("\n---\n"));
        return "ok";
      },
    });
  });
}
function plainMessage(id: string): Message {
  const msg = { id, threadId: "th_grp_cap", role: "user", senderUserId: srv.store.getSnapshotReadOnly().me.id, senderName: "me", kind: "text", text: "继续，换个方向", replyToId: null, createdAt: Date.now() } as Message;
  srv.store.mutate("seed_msg2", (snap) => { (snap.messagesByThread.th_grp_cap ??= []).push(msg); });
  return msg;
}

describe("capsules · non-concurrent continuation (soft steer)", () => {
  it("same bot, read permission revoked before the continuation: the old expanded reference is not merged back", async () => {
    const first = await startBusy("bot_reader", capsuleMessage(srv.store.getSnapshotReadOnly().me.id));
    expect(first).toContain("docId=doc_secret_cap");
    srv.store.mutate("revoke", (snap) => {
      const b = snap.bots.find((x) => x.id === "bot_reader")!;
      b.callPolicy = { ...b.callPolicy!, allowChatAndRead: false };
    });
    const input = await runNonConcurrent("bot_reader", plainMessage("msg_cont_1"));
    expect(input).toContain("继续，换个方向");
    expect(input).not.toContain("doc_secret_cap");
    expect(input).not.toContain("绝密路线图");
  });

  it("continuation target changes to another bot: the previous bot's prompt (and its references) is not merged", async () => {
    await startBusy("bot_reader", capsuleMessage(srv.store.getSnapshotReadOnly().me.id));
    const input = await runNonConcurrent("bot_blind", plainMessage("msg_cont_2"));
    expect(input).not.toContain("doc_secret_cap");
    expect(input).not.toContain("绝密路线图");
    // the user prompt section must not be the previous bot's merged turn (thread history may still show the message)
    expect(input.split("\n---\n")[0]).not.toContain("看看附带的文件");
    expect(input.split("\n---\n")[0]).not.toContain("Soft-Steer");
  });

  it("same bot, still allowed: the structured reference is regenerated for the continuation", async () => {
    await startBusy("bot_reader", capsuleMessage(srv.store.getSnapshotReadOnly().me.id));
    const input = await runNonConcurrent("bot_reader", plainMessage("msg_cont_3"));
    expect(input).toContain("看看附带的文件");
    expect(input).toContain("docId=doc_secret_cap");
  });
});
