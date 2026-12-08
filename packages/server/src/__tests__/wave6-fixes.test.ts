import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Bot, Friend, Group, Message, ThreadSummary } from "@3pace/shared";
import {
  dispatchIncomingPeerMessageToLocalBots,
  getBotTurnQueueLength,
  postThreadMessage,
} from "../chat-engine.ts";
import { cleanupStaleP2pLiveMessages, ThreePaceStore } from "../db.ts";
import { P2pSyncCoordinator } from "../p2p/sync.ts";
import { RemoteControlManager } from "../runtime/remote-control.ts";

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

describe("Wave 6 fixes (p2p_live dedupe, remote-control scroll coords, busy-elsewhere guard)", () => {
  const dirs: string[] = [];

  afterEach(() => {
    while (dirs.length > 0) {
      const dir = dirs.pop()!;
      try {
        fs.rmSync(dir, { recursive: true, force: true });
      } catch {
        // ignore cleanup errors
      }
    }
  });

  describe("1. p2p_live_* duplicate & ghost placeholder cleanup", () => {
    let store: ThreePaceStore;
    let sync: P2pSyncCoordinator;
    const peerRawId = "peer_node_kroos_123456";
    const peerNodeId = `iroh://${peerRawId}`;
    const friendId = "fr_alice_w6";
    const groupId = "grp_w6_shared";
    const threadId = "th_grp_w6_shared";
    const remoteBotId = `remote:${peerRawId}:bot_kroos`;
    const otherRemoteBotId = `remote:${peerRawId}:bot_bsilva`;

    beforeEach(() => {
      const dir = makeTempDir("3pace-wave6-p2p-");
      dirs.push(dir);
      store = new ThreePaceStore(dir);
      sync = new P2pSyncCoordinator(store);

      const now = Date.now();
      store.mutate("seed_wave6_p2p", (snap) => {
        const friend: Friend = {
          id: friendId,
          name: "Alice",
          status: "online",
          note: "",
          irohNodeId: peerNodeId,
          dmThreadId: "th_dm_alice_w6",
          addedAt: now,
          lastSeenAt: now,
        };
        snap.friends.push(friend);

        const defaultCallPolicy: Bot["callPolicy"] = {
          allowedCallers: ["*"],
          allowChatAndRead: true,
          allowDocAndSheetWrite: false,
          allowShellExecution: false,
          allowMiniAppWrite: false,
          allowBrowserControl: false,
          exposeOwnerPrivateMemoryInGroups: false,
        };

        const kroos: Bot = {
          id: remoteBotId,
          name: "Kroos",
          title: "架构师",
          engine: "claude",
          model: "claude-sonnet-4",
          avatarShape: "circle",
          avatarColor: "#3B82F6",
          avatarUrl: null,
          ownerId: friendId,
          ownerName: "Alice",
          ownerDeviceName: "Alice Mac",
          ownerNodeId: peerRawId,
          isRemoteFriendBot: true,
          dmThreadId: "th_dm_bot_kroos",
          busy: false,
          turnPhase: "idle",
          activeThreadId: null,
          currentActivity: null,
          systemPrompt: "",
          memoryGeneral: "",
          memoryOwnerPrivate: "",
          skillIds: [],
          callPolicy: defaultCallPolicy,
          createdAt: now,
        };
        const bsilva: Bot = {
          ...kroos,
          id: otherRemoteBotId,
          name: "B席",
        };
        snap.bots.push(kroos, bsilva);

        const group: Group = {
          id: groupId,
          name: "Wave6 联调群",
          threadId,
          memberFriendIds: [friendId],
          memberBotIds: [remoteBotId, otherRemoteBotId],
          defaultResponder: { kind: "auto" },
          workflowMode: "chat",
          createdAt: now,
          updatedAt: now,
        };
        snap.groups.push(group);

        const thread: ThreadSummary = {
          id: threadId,
          kind: "group",
          targetId: groupId,
          title: group.name,
          subtitle: "",
          pinned: false,
          hidden: false,
          unreadCount: 0,
          lastMessagePreview: "",
          lastMessageAt: now,
        };
        snap.threads.push(thread);
        snap.messagesByThread[threadId] = [];
      });
    });

    it("removes matching p2p_live_* placeholder and broadcasts message_deleted when final msg_* bot reply arrives", () => {
      const now = Date.now();
      // Create a streaming p2p_live_* placeholder for Kroos (no messageId -> generates p2p_live_*)
      const liveRes = sync.handleIncomingBotTurnStatus({
        fromNodeId: peerNodeId,
        threadId,
        groupId,
        botId: "bot_kroos",
        botName: "Kroos",
        turnPhase: "thinking",
        currentActivity: "思考中",
        busy: true,
        partialText: "正在分析方案...",
        at: now,
      });
      expect(liveRes.ok).toBe(true);
      expect(liveRes.upsertedMessageId).toMatch(/^p2p_live_/);
      const kroosLiveId = liveRes.upsertedMessageId!;

      // Also create a streaming p2p_live_* placeholder for another bot (B席) that must NOT be removed
      const otherLiveRes = sync.handleIncomingBotTurnStatus({
        fromNodeId: peerNodeId,
        threadId,
        groupId,
        botId: "bot_bsilva",
        botName: "B席",
        turnPhase: "thinking",
        currentActivity: "分析中",
        busy: true,
        partialText: "B席 正在分析...",
        at: now + 5,
      });
      expect(otherLiveRes.ok).toBe(true);
      const bsilvaLiveId = otherLiveRes.upsertedMessageId!;

      const deletedEvents: Array<{ type: string; threadId?: string; messageId?: string }> = [];
      const unsub = store.subscribe((ev) => {
        const raw = ev as unknown as { type: string; threadId?: string; messageId?: string };
        if (raw.type === "message_deleted") {
          deletedEvents.push(raw);
        }
      });

      try {
        const finalRes = sync.handleIncomingEnvelope({
          fromNodeId: peerNodeId,
          fromName: "Alice",
          groupId,
          threadId,
          threadKind: "group",
          message: {
            id: "msg_final_kroos_1",
            threadId,
            role: "bot",
            kind: "text",
            senderBotId: remoteBotId,
            senderName: "Kroos",
            text: "这是 Kroos 的最终完整回复。",
            createdAt: now + 1000,
          },
        });
        expect(finalRes.ok).toBe(true);
        expect(finalRes.deduplicated).toBe(false);

        const msgs = store.getSnapshot().messagesByThread[threadId] ?? [];
        expect(msgs.some((m) => m.id === kroosLiveId)).toBe(false);
        expect(msgs.some((m) => m.id === "msg_final_kroos_1")).toBe(true);
        expect(msgs.some((m) => m.id === bsilvaLiveId)).toBe(true);

        expect(deletedEvents).toHaveLength(1);
        expect(deletedEvents[0]).toMatchObject({
          type: "message_deleted",
          threadId,
          messageId: kroosLiveId,
        });
      } finally {
        unsub();
      }
    });

    it("removes empty p2p_live_* ghost placeholder and broadcasts message_deleted on idle bot-status", () => {
      const now = Date.now();
      // Create an empty p2p_live_* placeholder (activity only, no partialText)
      const liveRes = sync.handleIncomingBotTurnStatus({
        fromNodeId: peerNodeId,
        threadId,
        groupId,
        botId: "bot_kroos",
        botName: "Kroos",
        turnPhase: "reading",
        currentActivity: "正在读代码",
        busy: true,
        at: now,
      });
      expect(liveRes.ok).toBe(true);
      expect(liveRes.upsertedMessageId).toMatch(/^p2p_live_/);
      const ghostId = liveRes.upsertedMessageId!;

      const beforeMsgs = store.getSnapshot().messagesByThread[threadId] ?? [];
      expect(beforeMsgs.some((m) => m.id === ghostId && !(m.text || "").trim())).toBe(true);

      const deletedEvents: Array<{ type: string; threadId?: string; messageId?: string }> = [];
      const unsub = store.subscribe((ev) => {
        const raw = ev as unknown as { type: string; threadId?: string; messageId?: string };
        if (raw.type === "message_deleted") {
          deletedEvents.push(raw);
        }
      });

      try {
        const idleRes = sync.handleIncomingBotTurnStatus({
          fromNodeId: peerNodeId,
          threadId,
          groupId,
          botId: "bot_kroos",
          botName: "Kroos",
          turnPhase: "idle",
          busy: false,
          at: now + 500,
        });
        expect(idleRes.ok).toBe(true);

        const afterMsgs = store.getSnapshot().messagesByThread[threadId] ?? [];
        expect(afterMsgs.some((m) => m.id === ghostId)).toBe(false);
        expect(deletedEvents).toHaveLength(1);
        expect(deletedEvents[0]).toMatchObject({
          type: "message_deleted",
          threadId,
          messageId: ghostId,
        });
      } finally {
        unsub();
      }
    });

    it("cleans up stale empty streaming p2p_live_* and duplicate p2p_live_* before real reply on startup", () => {
      const now = Date.now();
      const snap = store.getSnapshot();
      snap.messagesByThread[threadId] = [
        {
          id: "p2p_live_ghost_1",
          threadId,
          role: "bot",
          kind: "text",
          senderBotId: remoteBotId,
          senderName: "Kroos",
          text: "",
          createdAt: now - 10_000,
          streaming: true,
        } as Message & { streaming?: boolean },
        {
          id: "p2p_live_dup_1",
          threadId,
          role: "bot",
          kind: "text",
          senderBotId: remoteBotId,
          senderName: "Kroos",
          text: "流式中间稿...",
          createdAt: now - 5_000,
          streaming: false,
        } as Message & { streaming?: boolean },
        {
          id: "msg_real_reply_1",
          threadId,
          role: "bot",
          kind: "text",
          senderBotId: remoteBotId,
          senderName: "Kroos",
          text: "最终完整回复",
          createdAt: now - 2_000,
        },
        {
          id: "p2p_live_orphan_text",
          threadId,
          role: "bot",
          kind: "text",
          senderBotId: otherRemoteBotId,
          senderName: "B席",
          text: "独立保留的文本",
          createdAt: now - 1_000,
          streaming: true,
        } as Message & { streaming?: boolean },
      ];

      const changed = cleanupStaleP2pLiveMessages(snap);
      expect(changed).toBe(true);

      const remaining = snap.messagesByThread[threadId] ?? [];
      expect(remaining.map((m) => m.id)).toEqual(["msg_real_reply_1", "p2p_live_orphan_text"]);
      expect((remaining[1] as Message & { streaming?: boolean }).streaming).toBe(false);
    });
  });

  describe("2. Remote Control handleScroll forwards x/y coordinates", () => {
    it("forwards normalized x, y, and display to Electron bridge and omits invalid coords", async () => {
      const receivedPayloads: Array<Record<string, unknown>> = [];
      const server = http.createServer((req, res) => {
        const chunks: Buffer[] = [];
        req.on("data", (chunk) => chunks.push(chunk));
        req.on("end", () => {
          const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>;
          receivedPayloads.push(parsed);
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: true, action: parsed.action, detail: "ok" }));
        });
      });

      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
      const addr = server.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;

      const prevTestMode = process.env.THREE_PACE_TEST_MODE;
      const prevBridgeUrl = process.env.THREE_PACE_ELECTRON_BRIDGE_URL;
      const prevBridgeToken = process.env.THREE_PACE_ELECTRON_BRIDGE_TOKEN;
      delete process.env.THREE_PACE_TEST_MODE;
      process.env.THREE_PACE_ELECTRON_BRIDGE_URL = `http://127.0.0.1:${port}`;
      process.env.THREE_PACE_ELECTRON_BRIDGE_TOKEN = "test-bridge-token";

      try {
        const rcm = new RemoteControlManager();
        if (process.platform === "darwin") {
          const resWithCoords = await rcm.executeAction({
            action: "scroll",
            dy: -180,
            dx: 24,
            x: 0.45,
            y: 0.72,
            display: 2,
          });
          expect(resWithCoords.ok).toBe(true);
          expect(receivedPayloads[0]).toEqual({
            action: "scroll",
            dy: -180,
            dx: 24,
            x: 0.45,
            y: 0.72,
            display: 2,
          });

          const resWithoutCoords = await rcm.executeAction({
            action: "scroll",
            dy: 90,
            dx: 0,
            x: 1.5, // out of [0, 1] -> ignored
            y: 0.5,
          });
          expect(resWithoutCoords.ok).toBe(true);
          expect(receivedPayloads[1]).toEqual({
            action: "scroll",
            dy: 90,
            dx: 0,
          });
        }
      } finally {
        if (prevTestMode !== undefined) process.env.THREE_PACE_TEST_MODE = prevTestMode;
        else delete process.env.THREE_PACE_TEST_MODE;
        if (prevBridgeUrl !== undefined) process.env.THREE_PACE_ELECTRON_BRIDGE_URL = prevBridgeUrl;
        else delete process.env.THREE_PACE_ELECTRON_BRIDGE_URL;
        if (prevBridgeToken !== undefined) process.env.THREE_PACE_ELECTRON_BRIDGE_TOKEN = prevBridgeToken;
        else delete process.env.THREE_PACE_ELECTRON_BRIDGE_TOKEN;
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
    });
  });

  describe("3. Busy-elsewhere guard prevents invoking a bot busy in another thread", () => {
    it("blocks invoking a bot busy in thread A when @mentioned in thread B, posts system notice, and keeps same-thread allowed", () => {
      const dir = makeTempDir("3pace-wave6-busy-");
      dirs.push(dir);
      const store = new ThreePaceStore(dir);
      const prevTestMode = process.env.THREE_PACE_TEST_MODE;
      process.env.THREE_PACE_TEST_MODE = "1";

      try {
        const now = Date.now();
        let targetBotId = "";
        let targetBotName = "";
        const threadA = "th_busy_a";
        const threadB = "th_busy_b";
        const groupA = "grp_busy_a";
        const groupB = "grp_busy_b";

        store.mutate("seed_busy_elsewhere", (snap) => {
          let localBot = snap.bots.find((b) => b.isRemoteFriendBot !== true);
          if (!localBot) {
            const createdBot: Bot = {
              id: "bot_local_w6",
              name: "Modric",
              title: "工程师",
              engine: "claude",
              model: "claude-sonnet-4",
              avatarShape: "circle",
              avatarColor: "#10B981",
              avatarUrl: null,
              ownerId: snap.me.id,
              ownerName: snap.me.name,
              ownerDeviceName: "Local Mac",
              isRemoteFriendBot: false,
              dmThreadId: "th_dm_bot_local_w6",
              busy: false,
              turnPhase: "idle",
              activeThreadId: null,
              currentActivity: null,
              systemPrompt: "",
              memoryGeneral: "",
              memoryOwnerPrivate: "",
              skillIds: [],
              callPolicy: {
                allowedCallers: ["*"],
                allowChatAndRead: true,
                allowDocAndSheetWrite: false,
                allowShellExecution: false,
                allowMiniAppWrite: false,
                allowBrowserControl: false,
          exposeOwnerPrivateMemoryInGroups: false,
                    },
              createdAt: now,
            };
            snap.bots.push(createdBot);
            localBot = createdBot;
          }
          targetBotId = localBot.id;
          targetBotName = localBot.name;
          localBot.busy = true;
          localBot.turnPhase = "thinking";
          localBot.activeThreadId = threadA;

          snap.groups.push(
            {
              id: groupA,
              name: "Thread A 群",
              threadId: threadA,
              memberFriendIds: [],
              memberBotIds: [targetBotId],
              defaultResponder: { kind: "auto" },
              workflowMode: "chat",
              createdAt: now,
              updatedAt: now,
            },
            {
              id: groupB,
              name: "Thread B 群",
              threadId: threadB,
              memberFriendIds: [],
              memberBotIds: [targetBotId],
              defaultResponder: { kind: "auto" },
              workflowMode: "chat",
              createdAt: now,
              updatedAt: now,
            },
          );
          snap.threads.push(
            {
              id: threadA,
              kind: "group",
              targetId: groupA,
              title: "Thread A 群",
              subtitle: "",
              pinned: false,
              hidden: false,
              unreadCount: 0,
              lastMessagePreview: "",
              lastMessageAt: now,
            },
            {
              id: threadB,
              kind: "group",
              targetId: groupB,
              title: "Thread B 群",
              subtitle: "",
              pinned: false,
              hidden: false,
              unreadCount: 0,
              lastMessagePreview: "",
              lastMessageAt: now,
            },
          );
          snap.messagesByThread[threadA] = [];
          snap.messagesByThread[threadB] = [];
        });

        // 1) Invoking from thread B while bot is busy in thread A -> blocked + system notice
        const resB = postThreadMessage(store, threadB, {
          text: `@${targetBotName} 帮我看一下这个问题`,
        });
        expect(resB.ok).toBe(true);
        expect(resB.botMessages).toHaveLength(0);
        expect(getBotTurnQueueLength(targetBotId)).toBe(0);

        const msgsB = store.getSnapshot().messagesByThread[threadB] ?? [];
        const noticeB = msgsB.find((m) => m.role === "system" && m.text.includes(targetBotName));
        expect(noticeB).toBeDefined();
        expect(noticeB!.text).toContain("当前正在其他会话忙碌中");

        // 2) Remote peer @mention in thread B while bot is busy in thread A -> also blocked + notice
        const peerDispatchB = dispatchIncomingPeerMessageToLocalBots(store, threadB, {
          id: "msg_peer_b_1",
          threadId: threadB,
          role: "bot",
          kind: "text",
          isRemoteFriend: true,
          senderFriendId: "fr_peer_1",
          senderName: "Bob",
          text: `@${targetBotName} 远程呼叫测试`,
          createdAt: now + 100,
        });
        expect(peerDispatchB.dispatchedBotIds).toHaveLength(0);
        expect(peerDispatchB.botMessages).toHaveLength(0);

        // 3) Invoking from the SAME thread A -> NOT blocked by busy-elsewhere guard
        const resA = postThreadMessage(store, threadA, {
          text: `@${targetBotName} 同会话继续补充`,
        });
        expect(resA.ok).toBe(true);
        const msgsA = store.getSnapshot().messagesByThread[threadA] ?? [];
        expect(msgsA.some((m) => m.role === "system" && m.text.includes("其他会话忙碌中"))).toBe(false);
        expect(resA.botMessages.length).toBeGreaterThan(0);
      } finally {
        if (prevTestMode !== undefined) process.env.THREE_PACE_TEST_MODE = prevTestMode;
        else delete process.env.THREE_PACE_TEST_MODE;
      }
    });
  });
});
