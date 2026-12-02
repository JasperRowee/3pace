import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AppBootstrapSnapshot, Bot, Friend, Group, Message } from "@3pace/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  clearBotTurnQueue,
  enqueueBotTurn,
  getBotTurnQueueLength,
  pickRespondingBot,
  postThreadMessage,
  stopThreadAndClearQueues,
} from "./chat-engine.ts";
import { type RunningThreePaceServer, startThreePaceServer } from "./index.ts";

describe("Unified Message Routing State Machine & Per-Bot FIFO Turn Queue", () => {
  let tmpDir: string;
  let srv: RunningThreePaceServer;

  let simonBotId: string;
  let adiooBotId: string;
  let groupThreadId: string;
  let groupId: string;
  let friendDmThreadId: string;

  beforeEach(async () => {
    process.env.THREE_PACE_TEST_MODE = "1";
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "3pace-router-queue-"));
    srv = await startThreePaceServer({ port: 0, dataDir: tmpDir });

    await fetch(`${srv.baseUrl}/api/onboarding`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        myName: "Sen",
        assistant: { name: "Simon", avatarShape: "blob", avatarColor: "blue" },
      }),
    });

    // Seed Simon (claude-opus-4-6), Adioo (gpt-5.3-codex), an auto-routed group, and a friend_dm
    srv.store.mutate("seed_router_queue_fixtures", (snap) => {
      const now = Date.now();
      const simon = snap.bots[0]!;
      simon.name = "Simon";
      simon.engine = "claude";
      simon.model = "claude-opus-4-6";
      simon.busy = false;
      simonBotId = simon.id;

      adiooBotId = "bot_adioo";
      const adioo: Bot = {
        id: adiooBotId,
        name: "Adioo",
        title: "工程实现助手",
        ownerId: snap.me.id,
        ownerName: snap.me.name,
        ownerDeviceName: snap.me.deviceName,
        engine: "codex",
        model: "gpt-5.3-codex",
        memoryGeneral: "",
        memoryOwnerPrivate: "",
        systemPrompt: "You are Adioo.",
        callPolicy: {
          allowedCallers: ["*"],
          allowChatAndRead: true,
          allowDocAndSheetWrite: true,
          allowShellExecution: false,
          allowMiniAppWrite: false,
          allowBrowserControl: false,
          exposeOwnerPrivateMemoryInGroups: false,
        },
        skillIds: [],
        busy: false,
        turnPhase: "idle",
        currentActivity: null,
        dmThreadId: "thr_dm_adioo",
        createdAt: now,
      };
      snap.bots.push(adioo);

      // Make auto routing strongly prefer Simon so any replyToId test proves Priority 3 beats Priority 5
      snap.modelDomainPrefs = {
        customOrder: {
          overall: ["claude-opus-4-6", "gpt-5.3-codex"],
          backend: ["claude-opus-4-6", "gpt-5.3-codex"],
        },
        scoreDeltas: {},
        updatedAt: now,
      };

      groupId = "grp_router_test";
      groupThreadId = "thr_grp_router_test";
      const group: Group = {
        id: groupId,
        name: "架构讨论组",
        memberFriendIds: [],
        memberBotIds: [simonBotId, adiooBotId],
        defaultResponder: { kind: "auto" },
        recipientRouting: "auto",
        workflowMode: "chat",
        threadId: groupThreadId,
        createdAt: now,
      };
      const groupThread: AppBootstrapSnapshot["threads"][number] = {
        id: groupThreadId,
        kind: "group",
        targetId: groupId,
        title: group.name,
        unreadCount: 0,
        lastMessagePreview: "",
        lastMessageAt: now,
        pinned: false,
        hidden: false,
      };
      snap.groups.push(group);
      snap.threads.push(groupThread);
      snap.messagesByThread[groupThreadId] = [];

      const friend: Friend = {
        id: "fr_alice",
        name: "Alice",
        irohNodeId: "node_alice_test",
        status: "online",
        dmThreadId: "thr_fr_alice",
        addedAt: now,
      };
      friendDmThreadId = friend.dmThreadId;
      const friendThread: AppBootstrapSnapshot["threads"][number] = {
        id: friendDmThreadId,
        kind: "friend_dm",
        targetId: friend.id,
        title: friend.name,
        unreadCount: 0,
        lastMessagePreview: "",
        lastMessageAt: now,
        pinned: false,
        hidden: false,
      };
      snap.friends.push(friend);
      snap.threads.push(friendThread);
      snap.messagesByThread[friendDmThreadId] = [];
    });
  });

  afterEach(async () => {
    clearBotTurnQueue(srv.store);
    await srv.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("1. routes replyToId to Adioo unconditionally even in auto (按模型匹配) mode when Simon would win auto", async () => {
    const adiooMsgId = "msg_adioo_seed_1";
    srv.store.mutate("seed_adioo_message", (snap) => {
      const msg: Message = {
        id: adiooMsgId,
        threadId: groupThreadId,
        role: "bot",
        senderBotId: adiooBotId,
        senderName: "Adioo",
        kind: "text",
        text: "这是 Adioo 的分析结论",
        createdAt: Date.now() - 1000,
      };
      snap.messagesByThread[groupThreadId]!.push(msg);
    });

    // Sanity check: without replyToId, auto mode picks Simon
    const autoPicked = pickRespondingBot(srv.store.getSnapshot(), groupThreadId, "帮我继续分析后端接口");
    expect(autoPicked?.id).toBe(simonBotId);

    // With replyToId pointing to Adioo's message, Priority 3 unconditionally routes to Adioo
    const res = await fetch(`${srv.baseUrl}/api/threads/${encodeURIComponent(groupThreadId)}/messages`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        text: "展开讲讲这个方案的边界条件",
        replyToId: adiooMsgId,
      }),
    });
    expect(res.status).toBe(200);
    const json = (await res.json()) as { ok: boolean; message: Message; botMessages: Message[] };
    expect(json.ok).toBe(true);
    expect(json.message.replyToId).toBe(adiooMsgId);
    expect(json.botMessages.length).toBe(1);
    expect(json.botMessages[0]!.senderBotId).toBe(adiooBotId);
    expect(json.botMessages[0]!.senderName).toBe("Adioo");

    // Also verify replyToMessageId alias in routes.ts
    const aliasRes = await fetch(`${srv.baseUrl}/api/threads/${encodeURIComponent(groupThreadId)}/messages`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        text: "再补充一下性能指标",
        replyToMessageId: adiooMsgId,
      }),
    });
    expect(aliasRes.status).toBe(200);
    const aliasJson = (await aliasRes.json()) as { ok: boolean; message: Message; botMessages: Message[] };
    expect(aliasJson.message.replyToId).toBe(adiooMsgId);
    expect(aliasJson.botMessages[0]!.senderBotId).toBe(adiooBotId);
  });

  it("2. routes explicit @Adioo and @@Adioo to Adioo regardless of routing mode", () => {
    const snap = srv.store.getSnapshot();
    const modes = ["auto", "by_member", "model:claude-opus-4-6"] as const;

    for (const mode of modes) {
      const singleAt = pickRespondingBot(snap, groupThreadId, "@Adioo 请帮我看看这段代码", {
        recipientRouting: mode,
      });
      expect(singleAt?.id).toBe(adiooBotId);

      const doubleAt = pickRespondingBot(snap, groupThreadId, "@@Adioo 请帮我看看这段代码", {
        recipientRouting: mode,
      });
      expect(doubleAt?.id).toBe(adiooBotId);
    }

    // End-to-end postThreadMessage with @@Adioo under model:claude-opus-4-6
    const posted = postThreadMessage(srv.store, groupThreadId, {
      text: "@@Adioo 检查一下队列状态",
      recipientRouting: "model:claude-opus-4-6",
    });
    expect(posted.ok).toBe(true);
    expect(posted.botMessages.length).toBe(1);
    expect(posted.botMessages[0]!.senderBotId).toBe(adiooBotId);
  });

  it("3. enforces friend_dm boundary: plain message triggers no Bot, explicit @Simon routes to Simon", async () => {
    // Plain human-to-human message in friend_dm must NOT trigger any local Bot
    const plainRes = await fetch(`${srv.baseUrl}/api/threads/${encodeURIComponent(friendDmThreadId)}/messages`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "测试一下" }),
    });
    expect(plainRes.status).toBe(200);
    const plainJson = (await plainRes.json()) as { ok: boolean; botMessages: Message[] };
    expect(plainJson.ok).toBe(true);
    expect(plainJson.botMessages).toEqual([]);
    expect(plainJson.botMessages[0] ?? null).toBeNull();
    expect(pickRespondingBot(srv.store.getSnapshot(), friendDmThreadId, "测试一下")).toBeNull();

    // Explicitly mentioning @Simon in friend_dm DOES route to Simon
    const mentionRes = await fetch(`${srv.baseUrl}/api/threads/${encodeURIComponent(friendDmThreadId)}/messages`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "@Simon 帮我查一下" }),
    });
    expect(mentionRes.status).toBe(200);
    const mentionJson = (await mentionRes.json()) as { ok: boolean; botMessages: Message[] };
    expect(mentionJson.ok).toBe(true);
    expect(mentionJson.botMessages.length).toBe(1);
    expect(mentionJson.botMessages[0]!.senderBotId).toBe(simonBotId);
    expect(mentionJson.botMessages[0]!.senderName).toBe("Simon");
  });

  it("4. keeps replyToId targeting Adioo even when Adioo is busy (zero cross-routing to Simon)", () => {
    const adiooMsgId = "msg_adioo_busy_1";
    srv.store.mutate("mark_adioo_busy", (snap) => {
      const adioo = snap.bots.find((b) => b.id === adiooBotId)!;
      adioo.busy = true;
      adioo.turnPhase = "thinking";
      adioo.currentActivity = "正在分析核心日志";
      snap.messagesByThread[groupThreadId]!.push({
        id: adiooMsgId,
        threadId: groupThreadId,
        role: "bot",
        senderBotId: adiooBotId,
        senderName: "Adioo",
        kind: "text",
        text: "这是 Adioo 正在处理的任务",
        createdAt: Date.now() - 500,
      });
    });

    const picked = pickRespondingBot(srv.store.getSnapshot(), groupThreadId, "继续补充细节", {
      replyToId: adiooMsgId,
      recipientRouting: "auto",
    });
    expect(picked?.id).toBe(adiooBotId);

    const posted = postThreadMessage(srv.store, groupThreadId, {
      text: "继续补充细节",
      replyToId: adiooMsgId,
      recipientRouting: "auto",
    });
    expect(posted.ok).toBe(true);
    expect(posted.botMessages.length).toBe(1);
    expect(posted.botMessages[0]!.senderBotId).toBe(adiooBotId);
  });

  it("5. drains per-bot FIFO turn queue strictly in order and clears queued turns on stop", async () => {
    const order: string[] = [];
    let releaseFirst!: () => void;
    const firstTurnDone = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });

    let resolveAllDone!: () => void;
    const allDone = new Promise<void>((resolve) => {
      resolveAllDone = resolve;
    });

    // Turn 1 starts immediately
    const r1 = enqueueBotTurn(srv.store, adiooBotId, groupThreadId, async () => {
      order.push("turn1:start");
      srv.store.mutate("turn1_busy", (snap) => {
        const b = snap.bots.find((x) => x.id === adiooBotId)!;
        b.busy = true;
        b.currentActivity = "正在执行第 1 轮";
      });
      await firstTurnDone;
      srv.store.mutate("turn1_idle", (snap) => {
        const b = snap.bots.find((x) => x.id === adiooBotId)!;
        b.busy = false;
        b.currentActivity = null;
      });
      order.push("turn1:end");
    });
    expect(r1.queued).toBe(false);

    // Turn 2 & Turn 3 enqueue behind Turn 1 for the SAME bot
    const r2 = enqueueBotTurn(srv.store, adiooBotId, groupThreadId, async () => {
      order.push("turn2:run");
    });
    const r3 = enqueueBotTurn(srv.store, adiooBotId, groupThreadId, async () => {
      order.push("turn3:run");
      resolveAllDone();
    });

    expect(r2.queued).toBe(true);
    expect(r2.queueLength).toBe(1);
    expect(r3.queued).toBe(true);
    expect(r3.queueLength).toBe(2);
    expect(getBotTurnQueueLength(adiooBotId)).toBe(2);

    const activityWhileQueued = srv.store.getSnapshot().bots.find((b) => b.id === adiooBotId)?.currentActivity;
    expect(activityWhileQueued).toContain("排队 +2");

    // Finish Turn 1 and verify strict FIFO drain: turn1 -> turn2 -> turn3
    releaseFirst();
    await allDone;
    // Allow finally microtask to settle
    await new Promise((r) => setTimeout(r, 10));

    expect(order).toEqual(["turn1:start", "turn1:end", "turn2:run", "turn3:run"]);
    expect(getBotTurnQueueLength(adiooBotId)).toBe(0);

    // Verify stopThreadAndClearQueues cancels pending queued turns
    let releaseBlocked!: () => void;
    const blockedDone = new Promise<void>((resolve) => {
      releaseBlocked = resolve;
    });
    const cancelledOrder: string[] = [];

    enqueueBotTurn(srv.store, adiooBotId, groupThreadId, async () => {
      cancelledOrder.push("active");
      await blockedDone;
    });
    enqueueBotTurn(srv.store, adiooBotId, groupThreadId, async () => {
      cancelledOrder.push("should_not_run");
    });
    expect(getBotTurnQueueLength(adiooBotId)).toBe(1);

    const stopRes = stopThreadAndClearQueues(srv.store, groupThreadId);
    expect(stopRes.ok).toBe(true);
    expect(stopRes.clearedQueued).toBe(1);
    expect(getBotTurnQueueLength(adiooBotId)).toBe(0);

    releaseBlocked();
    await new Promise((r) => setTimeout(r, 10));
    expect(cancelledOrder).toEqual(["active"]);
  });

  it("6. blocks Bots from hijacking @Yaki human mentions, human reply-to targets, and uninvited multi-human shared group chatter", () => {
    let sharedGroupThreadId = "";
    let yakiFriendId = "";
    let yakiMsgId = "";
    let adiooSharedMsgId = "";

    srv.store.mutate("seed_multi_human_group_routing", (snap) => {
      const now = Date.now();
      yakiFriendId = "fr_yaki";
      const yaki: Friend = {
        id: yakiFriendId,
        name: "Yaki",
        irohNodeId: "iroh://node_yaki_test",
        status: "online",
        dmThreadId: "thr_fr_yaki",
        addedAt: now,
      };
      snap.friends.push(yaki);

      sharedGroupThreadId = "thr_grp_multi_human";
      const sharedGroup: Group = {
        id: "grp_multi_human",
        name: "双人协作群",
        memberFriendIds: [yakiFriendId],
        memberBotIds: [simonBotId, adiooBotId],
        defaultResponder: { kind: "auto" },
        recipientRouting: "auto",
        workflowMode: "chat",
        threadId: sharedGroupThreadId,
        createdAt: now,
      };
      snap.groups.push(sharedGroup);
      snap.threads.push({
        id: sharedGroupThreadId,
        kind: "group",
        targetId: sharedGroup.id,
        title: sharedGroup.name,
        unreadCount: 0,
        lastMessagePreview: "",
        lastMessageAt: now,
        pinned: false,
        hidden: false,
      });

      yakiMsgId = "msg_yaki_remote_1";
      adiooSharedMsgId = "msg_adioo_shared_1";
      snap.messagesByThread[sharedGroupThreadId] = [
        {
          id: yakiMsgId,
          threadId: sharedGroupThreadId,
          role: "bot", // P2P remote friend messages normalize to role "bot" without senderBotId
          senderUserId: yakiFriendId,
          senderName: "Yaki",
          kind: "text",
          text: "我这边刚更新了设计稿",
          createdAt: now - 2000,
        },
        {
          id: adiooSharedMsgId,
          threadId: sharedGroupThreadId,
          role: "bot",
          senderBotId: adiooBotId,
          senderName: "Adioo",
          kind: "text",
          text: "这是 Adioo 在双人群里的代码分析",
          createdAt: now - 1000,
        },
      ];
    });

    const snap = srv.store.getSnapshot();

    // Rule A: @Yaki in single-human AI group -> returns null (Simon must NOT hijack)
    expect(pickRespondingBot(snap, groupThreadId, "@Yaki 帮我确认一下这个方案")).toBeNull();
    // Rule A: @Yaki in multi-human shared group -> returns null
    expect(pickRespondingBot(snap, sharedGroupThreadId, "@Yaki 晚上一起过一下")).toBeNull();

    // Rule B: replying to a human friend's message without @Bot -> returns null
    expect(
      pickRespondingBot(snap, sharedGroupThreadId, "收到，我马上看", {
        replyToId: yakiMsgId,
      }),
    ).toBeNull();

    // Rule C: plain message in multi-human shared group without @Bot -> returns null
    expect(pickRespondingBot(snap, sharedGroupThreadId, "我们明天上午十点同步下进度")).toBeNull();
    const postedPlain = postThreadMessage(srv.store, sharedGroupThreadId, {
      text: "我们明天上午十点同步下进度",
    });
    expect(postedPlain.ok).toBe(true);
    expect(postedPlain.botMessages).toEqual([]);

    // Explicit @Adioo in multi-human shared group STILL routes to Adioo
    const mentionAdioo = pickRespondingBot(snap, sharedGroupThreadId, "@Adioo 帮我们审一下 PR");
    expect(mentionAdioo?.id).toBe(adiooBotId);

    // Replying to Adioo's message in multi-human shared group STILL routes to Adioo
    const replyAdioo = pickRespondingBot(snap, sharedGroupThreadId, "能再展开讲讲边界条件吗", {
      replyToId: adiooSharedMsgId,
    });
    expect(replyAdioo?.id).toBe(adiooBotId);

    // Single-human AI group (memberFriendIds.length === 0) STILL keeps full auto smart routing
    expect(pickRespondingBot(snap, groupThreadId, "帮我继续分析后端接口")?.id).toBe(simonBotId);
  });
});
