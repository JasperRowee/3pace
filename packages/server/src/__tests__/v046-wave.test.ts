import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Bot, Friend, Group, Message } from "@3pace/shared";
import { afterEach, describe, expect, it } from "vitest";
import { classifyToolTurnPhase, startThreadAiRun } from "../ai/runner.ts";
import { dedupeRepeatedFinalText, mergeStreamTextChunk } from "../ai/stream-exec.ts";
import { detectExplicitWorkflowDirective, dispatchIncomingPeerMessageToLocalBots } from "../chat-engine.ts";
import { ThreePaceStore } from "../db.ts";
import { P2pSyncCoordinator } from "../p2p/sync.ts";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("v0.4.6 wave fixes: activeThreadId, dedupe, db scrub, P2P discussionState, concise activity & parallel directive", () => {
  it("1. activeThreadId is set on active bot turn & cleared on idle (local runner + handleIncomingBotTurnStatus)", async () => {
    process.env.THREE_PACE_TEST_MODE = "1";
    process.env.THREE_PACE_DEMO_SEED = "0";
    const store = new ThreePaceStore(makeTempDir("3pace-v046-active-thread-"));
    const sync = new P2pSyncCoordinator(store);
    const peerNodeId = "iroh://peer-v046-bot-001";
    const groupId = "grp_v046_active";
    const threadId = "thr_v046_active";
    const remoteBotId = "bot_remote_v046_1";
    const now = Date.now();

    store.mutate("seed_v046_active_thread", (snap) => {
      snap.me.irohNodeId = "iroh://local-me-v046";
      const friend: Friend = {
        id: "fr_v046_1",
        name: "Bob",
        irohNodeId: peerNodeId,
        status: "online",
        note: "",
        dmThreadId: "thr_dm_bob",
        addedAt: now,
      };
      snap.friends.push(friend);

      const remoteBot: Bot = {
        id: remoteBotId,
        name: "Mode",
        title: "Remote Bot",
        ownerId: friend.id,
        ownerName: friend.name,
        ownerDeviceName: "Bob Mac",
        ownerNodeId: peerNodeId,
        isRemoteFriendBot: true,
        engine: "gemini",
        model: "gemini-2.5-pro",
        memoryGeneral: "",
        memoryOwnerPrivate: "",
        systemPrompt: "You are Mode.",
        callPolicy: {
          allowedCallers: [snap.me.id, friend.id],
          allowChatAndRead: true,
          allowDocAndSheetWrite: false,
          allowShellExecution: false,
          allowMiniAppWrite: false,
          allowBrowserControl: false,
          exposeOwnerPrivateMemoryInGroups: false,
        },
        skillIds: [],
        busy: false,
        turnPhase: "idle",
        activeThreadId: null,
        activeSurface: null,
        currentActivity: null,
        dmThreadId: "thr_dm_remote_mode",
        createdAt: now,
      };
      const localBotSeed: Bot = {
        id: "bot_local_v046_1",
        name: "LocalLead",
        title: "Local Bot",
        ownerId: snap.me.id,
        ownerName: snap.me.name,
        ownerDeviceName: "My Mac",
        engine: "claude",
        model: "claude-sonnet-4-6",
        memoryGeneral: "",
        memoryOwnerPrivate: "",
        systemPrompt: "You are LocalLead.",
        callPolicy: {
          allowedCallers: [snap.me.id, friend.id],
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
        activeThreadId: null,
        activeSurface: null,
        currentActivity: null,
        dmThreadId: "thr_dm_local_lead",
        createdAt: now,
      };
      snap.bots.push(localBotSeed, remoteBot);

      const grp: Group = {
        id: groupId,
        name: "Design Room",
        memberFriendIds: [friend.id],
        memberBotIds: [localBotSeed.id, remoteBotId],
        defaultResponder: { kind: "auto" },
        threadId,
        createdAt: now,
      };
      snap.groups.push(grp);
      snap.threads.push({
        id: threadId,
        kind: "group",
        targetId: groupId,
        title: grp.name,
        lastMessagePreview: "",
        lastMessageAt: now,
        unreadCount: 0,
        pinned: false,
        hidden: false,
      });
    });

    // Remote bot thinking in threadId -> activeThreadId set to threadId
    const activeRes = sync.handleIncomingBotTurnStatus(
      {
        botId: remoteBotId,
        botName: "Mode",
        threadId,
        groupId,
        turnPhase: "reading",
        currentActivity: "读取 DESIGN.md",
        busy: true,
      },
      peerNodeId,
    );
    expect(activeRes.ok).toBe(true);
    const botDuring = store.getSnapshot().bots.find((b) => b.id === remoteBotId)!;
    expect(botDuring.busy).toBe(true);
    expect(botDuring.turnPhase).toBe("reading");
    expect(botDuring.activeThreadId).toBe(threadId);

    // Remote bot goes idle -> activeThreadId cleared to null
    const idleRes = sync.handleIncomingBotTurnStatus(
      {
        botId: remoteBotId,
        botName: "Mode",
        threadId,
        groupId,
        turnPhase: "idle",
        busy: false,
      },
      peerNodeId,
    );
    expect(idleRes.ok).toBe(true);
    const botAfter = store.getSnapshot().bots.find((b) => b.id === remoteBotId)!;
    expect(botAfter.busy).toBe(false);
    expect(botAfter.turnPhase).toBe("idle");
    expect(botAfter.activeThreadId).toBeNull();

    // Local bot turn sets activeThreadId while running and clears on completion
    const localBot = store.getSnapshot().bots.find((b) => !b.isRemoteFriendBot)!;
    let observedThreadIdWhileRunning: string | null | undefined = null;
    await new Promise<void>((resolve) => {
      startThreadAiRun(store, {
        threadId,
        bot: localBot,
        isGroup: true,
        userMsg: {
          id: "msg_user_active_check",
          threadId,
          role: "user",
          senderName: "Me",
          kind: "text",
          text: "check activeThreadId",
          createdAt: Date.now(),
        },
        customRunner: async () => {
          observedThreadIdWhileRunning = store.getSnapshot().bots.find((b) => b.id === localBot.id)?.activeThreadId;
          return "done";
        },
        onTurnComplete: () => resolve(),
      });
    });
    expect(observedThreadIdWhileRunning).toBe(threadId);
    const localBotAfter = store.getSnapshot().bots.find((b) => b.id === localBot.id)!;
    expect(localBotAfter.busy).toBe(false);
    expect(localBotAfter.turnPhase).toBe("idle");
    expect(localBotAfter.activeThreadId).toBeNull();
  });

  it("2. duplicate final text dedupe prevents text + '\\n' + text and superset concatenation", () => {
    const reply = "已经完成 DESIGN.md 的检查，布局没有发现溢出的问题。";
    expect(dedupeRepeatedFinalText(`${reply}\n${reply}`)).toBe(reply);
    expect(dedupeRepeatedFinalText(`${reply}\n\n${reply}`)).toBe(reply);
    expect(dedupeRepeatedFinalText(`${reply}${reply}`)).toBe(reply);
    expect(dedupeRepeatedFinalText("你好世界\n你好世界")).toBe("你好世界");
    // Should not corrupt normal non-duplicated text
    expect(dedupeRepeatedFinalText("第一段内容。\n第二段完全不同的内容。")).toBe("第一段内容。\n第二段完全不同的内容。");

    // Stream chunk merger: ignore duplicate final message matching accumulated deltas
    let acc = "";
    const step1 = mergeStreamTextChunk(acc, "第一句。", "gemini");
    acc = step1.next;
    const step2 = mergeStreamTextChunk(acc, "第二句。", "gemini");
    acc = step2.next;
    expect(acc).toBe("第一句。第二句。");

    // Duplicate final payload equals accumulated
    const dup = mergeStreamTextChunk(acc, "第一句。第二句。", "gemini");
    expect(dup.next).toBe("第一句。第二句。");
    expect(dup.delta).toBe("");

    // Superset final payload replaces cleanly and only emits missing suffix
    const sup = mergeStreamTextChunk(acc, "第一句。第二句。补充结尾！", "gemini");
    expect(sup.next).toBe("第一句。第二句。补充结尾！");
    expect(sup.delta).toBe("补充结尾！");

    // Concise real currentActivity (null when no specific target)
    expect(classifyToolTurnPhase("read_file", "/Users/dev/Code/DESIGN.md")).toEqual({
      turnPhase: "reading",
      currentActivity: "读取 DESIGN.md",
    });
    expect(classifyToolTurnPhase("edit_file", "src/ghost-unified-app-v382.js")).toEqual({
      turnPhase: "operating",
      currentActivity: "编辑 ghost-unified-app-v382.js",
    });
    expect(classifyToolTurnPhase("run_command", "pnpm --filter @3pace/server test vitest")).toEqual({
      turnPhase: "testing",
      currentActivity: "运行 vitest",
    });
    expect(classifyToolTurnPhase("read_file", "")).toEqual({
      turnPhase: "reading",
      currentActivity: null,
    });
  });

  it("3. db.ts boot scrub clears isRemoteFriend: true on role: 'bot' messages and persists back to SQLite", () => {
    process.env.THREE_PACE_TEST_MODE = "1";
    process.env.THREE_PACE_DEMO_SEED = "0";
    const dataDir = makeTempDir("3pace-v046-db-scrub-");
    const store1 = new ThreePaceStore(dataDir);
    const threadId = "thr_v046_scrub_1";
    const now = Date.now();

    store1.mutate("seed_dirty_remote_bot_msg", (snap, helpers) => {
      snap.threads.push({
        id: threadId,
        kind: "group",
        targetId: "grp_v046_scrub",
        title: "Scrub Group",
        lastMessagePreview: "",
        lastMessageAt: now,
        unreadCount: 0,
        pinned: false,
        hidden: false,
      });
      const dirtyBotMsg: Message = {
        id: "msg_dirty_bot_1",
        threadId,
        role: "bot",
        senderBotId: "bot_mode",
        senderName: "莫德",
        isRemoteFriend: true,
        kind: "text",
        text: "历史灰头像 Bot 消息",
        createdAt: now,
      };
      const legitFriendMsg: Message = {
        id: "msg_legit_friend_1",
        threadId,
        role: "user",
        senderFriendId: "fr_alice",
        senderName: "Alice",
        isRemoteFriend: true,
        kind: "text",
        text: "好友人类消息应保留 isRemoteFriend",
        createdAt: now + 1,
      };
      (snap.messagesByThread[threadId] ??= []).push(dirtyBotMsg, legitFriendMsg);
      helpers.emitMessage(dirtyBotMsg);
      helpers.emitMessage(legitFriendMsg);
    });
    store1.close();

    // Reboot store -> loadFromSqlite() scrubs role === "bot" && isRemoteFriend === true
    const store2 = new ThreePaceStore(dataDir);
    const msgs2 = store2.getSnapshot().messagesByThread[threadId] ?? [];
    const cleanedBot = msgs2.find((m) => m.id === "msg_dirty_bot_1")!;
    const keptFriend = msgs2.find((m) => m.id === "msg_legit_friend_1")!;
    expect(cleanedBot.isRemoteFriend).toBe(false);
    expect(keptFriend.isRemoteFriend).toBe(true);
    store2.close();

    // Third boot verifies the scrubbed row was persisted back to SQLite
    const store3 = new ThreePaceStore(dataDir);
    const persistedBot = (store3.getSnapshot().messagesByThread[threadId] ?? []).find(
      (m) => m.id === "msg_dirty_bot_1",
    )!;
    expect(persistedBot.isRemoteFriend).toBe(false);
    store3.close();
  });

  it("4. P2P buildPeerRunContextForGroupMessage sends explicit discussionState: { enabled: false } and preserves oneShotWriteUnlocked: true", async () => {
    process.env.THREE_PACE_TEST_MODE = "1";
    process.env.THREE_PACE_DEMO_SEED = "0";
    const store = new ThreePaceStore(makeTempDir("3pace-v046-p2p-discuss-"));
    const sync = new P2pSyncCoordinator(store);
    const groupId = "grp_v046_discuss";
    const threadId = "thr_v046_discuss";
    const now = Date.now();
    const localBotId = "bot_local_discuss_1";

    store.mutate("seed_discuss_group", (snap) => {
      const localBotSeed: Bot = {
        id: localBotId,
        name: "CoderBot",
        title: "Coder",
        ownerId: snap.me.id,
        ownerName: snap.me.name,
        ownerDeviceName: "My Mac",
        engine: "claude",
        model: "claude-sonnet-4-6",
        memoryGeneral: "",
        memoryOwnerPrivate: "",
        systemPrompt: "You are CoderBot.",
        callPolicy: {
          allowedCallers: [snap.me.id, "fr_peer"],
          allowChatAndRead: true,
          allowDocAndSheetWrite: true,
          allowShellExecution: true,
          allowMiniAppWrite: true,
          allowBrowserControl: false,
          exposeOwnerPrivateMemoryInGroups: false,
        },
        skillIds: [],
        busy: false,
        turnPhase: "idle",
        activeThreadId: null,
        activeSurface: null,
        currentActivity: null,
        dmThreadId: "thr_dm_coder",
        createdAt: now,
      };
      snap.bots.push(localBotSeed);
      const grp: Group = {
        id: groupId,
        name: "P2P Discuss Group",
        memberFriendIds: [],
        memberBotIds: [localBotId],
        defaultResponder: { kind: "auto" },
        threadId,
        createdAt: now,
      };
      snap.groups.push(grp);
      snap.threads.push({
        id: threadId,
        kind: "group",
        targetId: groupId,
        title: grp.name,
        lastMessagePreview: "",
        lastMessageAt: now,
        unreadCount: 0,
        pinned: false,
        hidden: false,
      });
    });
    const localBot = store.getSnapshot().bots.find((b) => b.id === localBotId)!;

    const humanMsg: Message = {
      id: "msg_human_p2p_1",
      threadId,
      role: "user",
      senderName: "Me",
      kind: "text",
      text: `@${localBot.name} 开始修改`,
      createdAt: now,
    };

    const buildCtx = (sync as unknown as {
      buildPeerRunContextForGroupMessage: (
        snap: ReturnType<ThreePaceStore["getSnapshot"]>,
        tId: string,
        m: Message,
        gId: string,
      ) => { discussionState?: { enabled: boolean; style: string; oneShotWriteUnlocked?: boolean } | null } | null;
    }).buildPeerRunContextForGroupMessage.bind(sync);

    // Case A: Discussion Mode OFF on sender -> explicitly sends { enabled: false, style: "free" }
    const ctxOff = buildCtx(store.getSnapshot(), threadId, humanMsg, groupId);
    expect(ctxOff?.discussionState).toEqual({ enabled: false, style: "free" });

    // Case B: Discussion Mode ON + Greenlighted -> preserves oneShotWriteUnlocked: true
    store.mutate("enable_greenlight", (snap) => {
      const grp = snap.groups.find((g) => g.id === groupId)!;
      grp.discussionState = {
        enabled: true,
        style: "free",
        oneShotWriteUnlocked: true,
        unlockedAt: now,
      };
    });
    const ctxGreenlight = buildCtx(store.getSnapshot(), threadId, humanMsg, groupId);
    expect(ctxGreenlight?.discussionState).toMatchObject({
      enabled: true,
      style: "free",
      oneShotWriteUnlocked: true,
    });

    // Case C: Receiver has stale local discussionState.enabled = true, but peer sends enabled: false -> turnReadOnly MUST be false!
    store.mutate("set_stale_readonly_on_receiver", (snap) => {
      const grp = snap.groups.find((g) => g.id === groupId)!;
      grp.discussionState = { enabled: true, style: "free", oneShotWriteUnlocked: false };
    });

    let capturedReadOnlyWhenPeerOff: boolean | undefined;
    dispatchIncomingPeerMessageToLocalBots(
      store,
      threadId,
      { ...humanMsg, id: "msg_peer_off", isRemoteFriend: true, senderFriendId: "fr_peer" },
      {
        customRunner: async (ctx) => {
          capturedReadOnlyWhenPeerOff = ctx.readOnly;
          return "ok";
        },
      },
      { discussionState: { enabled: false, style: "free" } },
    );
    await new Promise((r) => setTimeout(r, 40));
    expect(capturedReadOnlyWhenPeerOff).toBe(false);

    // Case D: Peer sends enabled: true + oneShotWriteUnlocked: true -> turnReadOnly MUST be false!
    let capturedReadOnlyWhenGreenlight: boolean | undefined;
    dispatchIncomingPeerMessageToLocalBots(
      store,
      threadId,
      { ...humanMsg, id: "msg_peer_greenlight", isRemoteFriend: true, senderFriendId: "fr_peer" },
      {
        customRunner: async (ctx) => {
          capturedReadOnlyWhenGreenlight = ctx.readOnly;
          return "ok";
        },
      },
      { discussionState: { enabled: true, style: "free", oneShotWriteUnlocked: true } },
    );
    await new Promise((r) => setTimeout(r, 40));
    expect(capturedReadOnlyWhenGreenlight).toBe(false);

    // Case E: Concise parallel workflow directive matches "安排并行" / "并行做"
    const p1 = detectExplicitWorkflowDirective("请把这几个任务安排并行推进");
    expect(p1).not.toBeNull();
    expect(p1?.nodes.some((n) => n.type === "parallel")).toBe(true);
    const p2 = detectExplicitWorkflowDirective("这两个模块并行做一下");
    expect(p2).not.toBeNull();
    expect(p2?.nodes.some((n) => n.type === "parallel")).toBe(true);
  });
});
