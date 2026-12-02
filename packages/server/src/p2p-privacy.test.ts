import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Bot, Friend, Group, Message } from "@3pace/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ThreePaceStore } from "./db.ts";
import { P2pSyncCoordinator, type P2pMessageEnvelope } from "./p2p/sync.ts";

describe("P2P privacy isolation and envelope handling", () => {
  let tmpDir: string;
  let store: ThreePaceStore;
  let sync: P2pSyncCoordinator;

  const friendBNodeId = "iroh://friend-b-node-id-0001?relay=https%3A%2F%2Frelay.example.com&name=FriendB";
  const friendCNodeId = "iroh://friend-c-node-id-0002";
  const unknownNodeId = "iroh://unknown-stranger-9999";

  let friendB: Friend;
  let friendC: Friend;
  let privateBot: Bot;
  let sharedBot: Bot;
  let privateGroup: Group;
  let sharedGroup: Group;

  beforeEach(() => {
    process.env.THREE_PACE_TEST_MODE = "1";
    process.env.THREE_PACE_DEMO_SEED = "0";
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "3pace-p2p-privacy-"));
    store = new ThreePaceStore(tmpDir);
    sync = new P2pSyncCoordinator(store);

    const now = Date.now();

    store.mutate("seed_privacy_fixture", (snap) => {
      snap.me.irohNodeId = "iroh://local-owner-node-0000";

      privateBot = {
        id: "bot_private_only",
        name: "PrivateBot",
        title: "Owner Private Assistant",
        ownerId: snap.me.id,
        ownerName: snap.me.name,
        ownerDeviceName: snap.me.deviceName,
        engine: "claude",
        model: "claude-opus-4-6",
        memoryGeneral: "",
        memoryOwnerPrivate: "SUPER_SECRET_OWNER_MEMORY",
        systemPrompt: "",
        callPolicy: {
          allowedCallers: [snap.me.id],
          allowChatAndRead: true,
          allowDocAndSheetWrite: false,
          allowShellExecution: false,
          allowMiniAppWrite: false,
          allowBrowserControl: false,
          exposeOwnerPrivateMemoryInGroups: false,
        },
        skillIds: [],
        busy: false,
        dmThreadId: "thr_bot_private_only",
        createdAt: now,
      };

      sharedBot = {
        ...privateBot,
        id: "bot_shared_group",
        name: "SharedBot",
        title: "Shared Group Assistant",
        memoryOwnerPrivate: "",
        dmThreadId: "thr_bot_shared_group",
      };

      snap.bots.push(privateBot, sharedBot);

      friendB = {
        id: "fr_b",
        name: "Friend B",
        note: "",
        avatarUrl: null,
        irohNodeId: friendBNodeId,
        status: "online",
        dmThreadId: "thr_dm_fr_b",
        addedAt: now,
      };

      friendC = {
        id: "fr_c",
        name: "Friend C",
        note: "",
        avatarUrl: null,
        irohNodeId: friendCNodeId,
        status: "online",
        dmThreadId: "thr_dm_fr_c",
        addedAt: now,
      };

      snap.friends.push(friendB, friendC);

      privateGroup = {
        id: "grp_private",
        name: "Private Group (No Friend B)",
        memberFriendIds: [friendC.id],
        memberBotIds: [privateBot.id],
        defaultResponder: { kind: "auto" },
        workflowMode: "chat",
        threadId: "thr_grp_private",
        createdAt: now,
      };

      sharedGroup = {
        id: "grp_shared",
        name: "Shared Group (With Friend B)",
        memberFriendIds: [friendB.id],
        memberBotIds: [sharedBot.id],
        defaultResponder: { kind: "auto" },
        workflowMode: "chat",
        threadId: "thr_grp_shared",
        createdAt: now,
      };

      snap.groups.push(privateGroup, sharedGroup);

      snap.threads.push(
        {
          id: privateBot.dmThreadId,
          kind: "bot_dm",
          targetId: privateBot.id,
          title: privateBot.name,
          pinned: false,
          hidden: false,
          unreadCount: 0,
          lastMessagePreview: "Private bot secret",
          lastMessageAt: now,
        },
        {
          id: friendB.dmThreadId,
          kind: "friend_dm",
          targetId: friendB.id,
          title: friendB.name,
          pinned: false,
          hidden: false,
          unreadCount: 0,
          lastMessagePreview: "Hello Friend B",
          lastMessageAt: now,
        },
        {
          id: friendC.dmThreadId,
          kind: "friend_dm",
          targetId: friendC.id,
          title: friendC.name,
          pinned: false,
          hidden: false,
          unreadCount: 0,
          lastMessagePreview: "Secret DM with Friend C",
          lastMessageAt: now,
        },
        {
          id: privateGroup.threadId,
          kind: "group",
          targetId: privateGroup.id,
          title: privateGroup.name,
          pinned: false,
          hidden: false,
          unreadCount: 0,
          lastMessagePreview: "Private group discussion",
          lastMessageAt: now,
        },
        {
          id: sharedGroup.threadId,
          kind: "group",
          targetId: sharedGroup.id,
          title: sharedGroup.name,
          pinned: false,
          hidden: false,
          unreadCount: 0,
          lastMessagePreview: "Shared group message",
          lastMessageAt: now,
        },
      );

      snap.messagesByThread[privateBot.dmThreadId] = [
        {
          id: "msg_private_bot_1",
          threadId: privateBot.dmThreadId,
          role: "user",
          senderUserId: snap.me.id,
          senderName: snap.me.name,
          kind: "text",
          text: "TOP_SECRET_BOT_DM",
          createdAt: now + 1,
        },
      ];
      snap.messagesByThread[friendB.dmThreadId] = [
        {
          id: "msg_dm_b_1",
          threadId: friendB.dmThreadId,
          role: "user",
          senderUserId: snap.me.id,
          senderName: snap.me.name,
          kind: "text",
          text: "Hello Friend B in DM",
          createdAt: now + 2,
        },
      ];
      snap.messagesByThread[friendC.dmThreadId] = [
        {
          id: "msg_dm_c_1",
          threadId: friendC.dmThreadId,
          role: "user",
          senderUserId: snap.me.id,
          senderName: snap.me.name,
          kind: "text",
          text: "PRIVATE_DM_WITH_C",
          createdAt: now + 3,
        },
      ];
      snap.messagesByThread[privateGroup.threadId] = [
        {
          id: "msg_grp_priv_1",
          threadId: privateGroup.threadId,
          role: "user",
          senderUserId: snap.me.id,
          senderName: snap.me.name,
          kind: "text",
          text: "PRIVATE_GROUP_SECRET",
          createdAt: now + 4,
        },
      ];
      snap.messagesByThread[sharedGroup.threadId] = [
        {
          id: "msg_grp_shared_1",
          threadId: sharedGroup.threadId,
          role: "user",
          senderUserId: snap.me.id,
          senderName: snap.me.name,
          kind: "text",
          text: "Shared group hello for Friend B",
          createdAt: now + 5,
        },
      ];
    });
  });

  afterEach(() => {
    sync.stopBackgroundPullSync();
    store.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("exports ONLY Friend B's DM, shared groups, and shared group bots — never private bot_dm, other DMs, or private groups", () => {
    // Pass bare nodeId without query string to verify normalizeRawNodeId matching
    const exported = sync.exportMissedSince(0, { fromNodeId: "iroh://friend-b-node-id-0001" });

    expect(exported.ok).toBe(true);
    const exportedIds = exported.messages.map((env) => env.message.id);
    const exportedTexts = exported.messages.map((env) => env.message.text);

    // Allowed messages ARE exported
    expect(exportedIds).toContain("msg_dm_b_1");
    expect(exportedIds).toContain("msg_grp_shared_1");
    expect(exportedIds).toHaveLength(2);

    // Thread kinds are populated on envelopes
    const dmEnv = exported.messages.find((env) => env.message.id === "msg_dm_b_1")!;
    const grpEnv = exported.messages.find((env) => env.message.id === "msg_grp_shared_1")!;
    expect(dmEnv.threadKind).toBe("friend_dm");
    expect(grpEnv.threadKind).toBe("group");
    expect(grpEnv.groupId).toBe(sharedGroup.id);

    // Private messages are NEVER exported
    expect(exportedIds).not.toContain("msg_private_bot_1");
    expect(exportedIds).not.toContain("msg_dm_c_1");
    expect(exportedIds).not.toContain("msg_grp_priv_1");
    expect(exportedTexts.join(" ")).not.toContain("TOP_SECRET_BOT_DM");
    expect(exportedTexts.join(" ")).not.toContain("PRIVATE_DM_WITH_C");
    expect(exportedTexts.join(" ")).not.toContain("PRIVATE_GROUP_SECRET");

    // Only shared group bots are exported, never private bots
    const exportedBotIds = exported.botProfiles.map((b) => b.id);
    expect(exportedBotIds).toEqual([sharedBot.id]);
    expect(exportedBotIds).not.toContain(privateBot.id);
  });

  it("returns 0 messages and 0 bot profiles for unknown remoteNodeId or missing fromNodeId", () => {
    const unknownRes = sync.exportMissedSince(0, { fromNodeId: unknownNodeId });
    expect(unknownRes.ok).toBe(true);
    expect(unknownRes.messages).toEqual([]);
    expect(unknownRes.botProfiles).toEqual([]);

    const unauthRes = sync.exportMissedSince(0);
    expect(unauthRes.ok).toBe(true);
    expect(unauthRes.messages).toEqual([]);
    expect(unauthRes.botProfiles).toEqual([]);
  });

  it("normalizes incoming remote friend message role so it does not render as local user", () => {
    const incomingMsg: Message = {
      id: "msg_from_friend_b_1",
      threadId: "thr_dm_remote_side_id",
      role: "user",
      senderUserId: "remote_user_b",
      senderName: "Friend B",
      kind: "text",
      text: "Hey from Friend B!",
      createdAt: Date.now() + 100,
    };

    const res = sync.handleIncomingEnvelope({
      version: 1,
      envelopeId: "env_dm_b_1",
      fromNodeId: friendBNodeId,
      fromName: "Friend B",
      threadId: "thr_dm_remote_side_id",
      threadKind: "friend_dm",
      message: incomingMsg,
      sentAt: Date.now(),
      signature: "sig",
    });

    expect(res.ok).toBe(true);
    expect(res.deduplicated).toBe(false);
    expect(res.threadId).toBe(friendB.dmThreadId);
    expect(res.message?.role).not.toBe("user");
    expect(res.message?.role).toBe("bot");
    expect(res.message?.senderName).toBe("Friend B");

    const stored = store.getSnapshot().messagesByThread[friendB.dmThreadId] ?? [];
    const saved = stored.find((m) => m.id === "msg_from_friend_b_1");
    expect(saved).toBeDefined();
    expect(saved?.role).not.toBe("user");
    expect(saved?.role).toBe("bot");
  });

  it("rejects bot_dm envelopes and unknown group envelopes without dumping into threads[0]", () => {
    const snapBefore = store.getSnapshot();
    const firstThreadId = snapBefore.threads[0]!.id;
    const firstThreadCountBefore = (snapBefore.messagesByThread[firstThreadId] ?? []).length;

    const unknownGroupRes = sync.handleIncomingEnvelope({
      version: 1,
      envelopeId: "env_unknown_grp",
      fromNodeId: friendBNodeId,
      fromName: "Friend B",
      threadId: "thr_grp_does_not_exist",
      threadKind: "group",
      groupId: "grp_does_not_exist",
      message: {
        id: "msg_unknown_grp_1",
        threadId: "thr_grp_does_not_exist",
        role: "user",
        senderName: "Friend B",
        kind: "text",
        text: "Should never land in threads[0]",
        createdAt: Date.now() + 200,
      },
      sentAt: Date.now(),
      signature: "sig",
    });

    expect(unknownGroupRes.ok).toBe(false);
    expect(unknownGroupRes.error).toBe("Rejected non-shared thread envelope");

    const botDmRes = sync.handleIncomingEnvelope({
      version: 1,
      envelopeId: "env_bot_dm",
      fromNodeId: friendBNodeId,
      fromName: "Friend B",
      threadId: privateBot.dmThreadId,
      threadKind: "bot_dm" as unknown as P2pMessageEnvelope["threadKind"],
      message: {
        id: "msg_bot_dm_attack",
        threadId: privateBot.dmThreadId,
        role: "user",
        senderName: "Friend B",
        kind: "text",
        text: "Should never enter bot_dm",
        createdAt: Date.now() + 201,
      },
      sentAt: Date.now(),
      signature: "sig",
    });

    expect(botDmRes.ok).toBe(false);
    expect(botDmRes.error).toBe("Rejected non-shared thread envelope");

    const snapAfter = store.getSnapshot();
    expect((snapAfter.messagesByThread[firstThreadId] ?? []).length).toBe(firstThreadCountBefore);
    const allMsgIds = Object.values(snapAfter.messagesByThread)
      .flat()
      .map((m) => m.id);
    expect(allMsgIds).not.toContain("msg_unknown_grp_1");
    expect(allMsgIds).not.toContain("msg_bot_dm_attack");
  });

  it("handleIncomingGroupInvite creates BOTH the Project (with normDocs) AND the Group + Thread on the invitee store", () => {
    const inviterNodeId = "iroh://inviter-yaki-node-7777?relay=https%3A%2F%2Frelay.example.com&name=Yaki";
    const now = Date.now();

    const invitePayload = {
      inviter: {
        nodeId: inviterNodeId,
        name: "Yaki",
        relayUrl: "https://relay.example.com",
        directAddrs: ["192.168.1.20:9900"],
      },
      group: {
        id: "grp_p2p_launch",
        name: "产品发布群",
        threadId: "thr_grp_p2p_launch",
        projectId: "proj_p2p_launch",
        memberBotIds: [sharedBot.id],
        normDocs: [
          {
            id: "norm_grp_1",
            slot: "群内约定",
            title: "群内协作约定",
            content: "只在必要时 @Bot",
            alwaysLoad: true,
            order: 0,
            updatedAt: now,
          },
        ],
      },
      project: {
        id: "proj_p2p_launch",
        name: "3pace Launch",
        description: "Joint P2P launch workspace",
        sharedMarkdown: "# Launch Rules\nShip cleanly.",
        normDocs: [
          {
            id: "norm_proj_1",
            slot: "项目记忆",
            title: "项目记忆",
            content: "核心目标：完成跨 Mac 群聊与项目同步",
            alwaysLoad: true,
            order: 0,
            updatedAt: now,
          },
          {
            id: "norm_proj_2",
            slot: "设计规范",
            title: "设计规范",
            content: "保持简洁克制",
            alwaysLoad: true,
            order: 1,
            updatedAt: now,
          },
        ],
      },
      botProfiles: [
        {
          id: sharedBot.id,
          name: sharedBot.name,
          title: sharedBot.title,
          ownerId: sharedBot.ownerId,
          ownerName: sharedBot.ownerName,
          avatarColor: "emerald",
        },
      ],
    };

    const res = sync.handleIncomingGroupInvite(invitePayload, inviterNodeId);
    expect(res.ok).toBe(true);
    expect(res.groupId).toBe("grp_p2p_launch");
    expect(res.threadId).toBe("thr_grp_p2p_launch");
    expect(res.projectId).toBe("proj_p2p_launch");

    const snap = store.getSnapshot();
    const inviterFriend = snap.friends.find((f) => f.name === "Yaki");
    expect(inviterFriend).toBeDefined();

    const createdProj = snap.projects.find((p) => p.id === "proj_p2p_launch");
    expect(createdProj).toBeDefined();
    expect(createdProj?.name).toBe("3pace Launch");
    expect(createdProj?.sharedMarkdown).toBe("# Launch Rules\nShip cleanly.");
    expect(createdProj?.normDocs?.length).toBe(2);
    expect(createdProj?.normDocs?.[0]?.slot).toBe("项目记忆");
    expect(createdProj?.normDocs?.[1]?.slot).toBe("设计规范");

    const createdGrp = snap.groups.find((g) => g.id === "grp_p2p_launch");
    expect(createdGrp).toBeDefined();
    expect(createdGrp?.projectId).toBe("proj_p2p_launch");
    expect(createdGrp?.memberFriendIds).toContain(inviterFriend!.id);
    expect(createdGrp?.memberBotIds).toContain(sharedBot.id);
    expect(createdGrp?.normDocs?.length).toBe(1);

    const createdThread = snap.threads.find((t) => t.id === "thr_grp_p2p_launch");
    expect(createdThread).toBeDefined();
    expect(createdThread?.kind).toBe("group");
    expect(createdThread?.projectId).toBe("proj_p2p_launch");
    expect(createdThread?.projectName).toBe("3pace Launch");

    const welcomeMsgs = snap.messagesByThread["thr_grp_p2p_launch"] ?? [];
    expect(welcomeMsgs).toHaveLength(1);
    expect(welcomeMsgs[0]!.text).toBe("Yaki 邀请你加入了群聊「产品发布群」");

    // Duplicate invite must be deduplicated
    const res2 = sync.handleIncomingGroupInvite(invitePayload, inviterNodeId);
    expect(res2.ok).toBe(true);
    expect((store.getSnapshot().messagesByThread["thr_grp_p2p_launch"] ?? []).length).toBe(1);

    // Group remove cleanly detaches sender from memberFriendIds
    const remRes = sync.handleIncomingGroupRemove(
      { fromNodeId: inviterNodeId, groupId: "grp_p2p_launch" },
      inviterNodeId,
    );
    expect(remRes.ok).toBe(true);
    expect(remRes.removed).toBe(true);
    const grpAfterRemove = store.getSnapshot().groups.find((g) => g.id === "grp_p2p_launch");
    expect(grpAfterRemove?.memberFriendIds).not.toContain(inviterFriend!.id);
  });

  it("delivers small P2P image attachments inline via base64 and hydrates them on the receiver", () => {
    const tinyPngBytes = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");
    const srcFile = path.join(tmpDir, "tiny.png");
    fs.writeFileSync(srcFile, tinyPngBytes);

    // Add a message with a local attachment on the sender store and export it via exportMissedSince
    const now = Date.now() + 500;
    store.mutate("add_att_msg", (snap) => {
      snap.messagesByThread[friendB.dmThreadId]!.push({
        id: "msg_att_p2p_1",
        threadId: friendB.dmThreadId,
        role: "user",
        senderUserId: snap.me.id,
        senderName: snap.me.name,
        kind: "text",
        text: "看看这张截图",
        attachments: [
          {
            id: "att_tiny1",
            name: "tiny.png",
            mimeType: "image/png",
            sizeBytes: tinyPngBytes.length,
            kind: "image",
            url: "/api/attachments/att_tiny1/tiny.png",
            localPath: srcFile,
          },
        ],
        createdAt: now,
      });
    });

    const exported = sync.exportMissedSince(now - 1, { fromNodeId: friendBNodeId });
    const env = exported.messages.find((e) => e.message.id === "msg_att_p2p_1");
    expect(env).toBeDefined();
    const wireAtt = env!.message.attachments?.[0] as unknown as Record<string, unknown>;
    expect(typeof wireAtt?.inlineDataUrl).toBe("string");
    expect(String(wireAtt.inlineDataUrl)).toMatch(/^data:image\/png;base64,/);
    expect(wireAtt.localPath).toBeUndefined();

    // Receive on a fresh peer store and verify file is written into receiver's attachments dir
    const peerDir = fs.mkdtempSync(path.join(os.tmpdir(), "3pace-p2p-att-peer-"));
    const peerStore = new ThreePaceStore(peerDir);
    const peerSync = new P2pSyncCoordinator(peerStore);
    try {
      const handled = peerSync.handleIncomingEnvelope(env!);
      expect(handled.ok).toBe(true);
      const savedAtt = handled.message?.attachments?.[0];
      expect(savedAtt).toBeDefined();
      expect(savedAtt?.localPath).toBeDefined();
      expect(fs.existsSync(savedAtt!.localPath!)).toBe(true);
      expect(fs.readFileSync(savedAtt!.localPath!).equals(tinyPngBytes)).toBe(true);
      expect(savedAtt?.url).toContain("/api/attachments/att_tiny1/");
    } finally {
      peerSync.stopBackgroundPullSync();
      peerStore.close();
      fs.rmSync(peerDir, { recursive: true, force: true });
    }
  });
});
