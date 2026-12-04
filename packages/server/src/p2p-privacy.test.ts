import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Bot, Friend, Group, Message } from "@3pace/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ThreePaceStore } from "./db.ts";
import { type RunningThreePaceServer, startThreePaceServer } from "./index.ts";
import { buildFriendQrUri, normalizeFriendInput, parsePeerCard } from "./p2p/iroh.ts";
import { P2pSyncCoordinator, type P2pMessageEnvelope } from "./p2p/sync.ts";
import {
  listMobilePushDevices,
  notifyPairedMobiles,
  redactPushToken,
  registerMobilePushDevice,
} from "./runtime/push-notify.ts";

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
    expect(res.message?.isRemoteFriend).toBe(true);
    expect(res.message?.senderFriendId).toBe(friendB.id);
    expect(res.message?.senderBotId).toBeUndefined();

    const stored = store.getSnapshot().messagesByThread[friendB.dmThreadId] ?? [];
    const saved = stored.find((m) => m.id === "msg_from_friend_b_1");
    expect(saved).toBeDefined();
    expect(saved?.role).not.toBe("user");
    expect(saved?.role).toBe("bot");
    expect(saved?.isRemoteFriend).toBe(true);
    expect(saved?.senderFriendId).toBe(friendB.id);
    expect(saved?.senderBotId).toBeUndefined();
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
    store.mutate("seed_accepted_yaki_friend", (snap) => {
      snap.friends.push({
        id: "fr_yaki_accepted",
        name: "Yaki",
        note: "",
        avatarUrl: null,
        irohNodeId: inviterNodeId,
        status: "online",
        dmThreadId: "thr_dm_fr_yaki_accepted",
        addedAt: now,
      });
    });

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
      docs: [
        {
          id: "doc_shared_launch_1",
          title: "发布检查清单",
          kind: "doc" as const,
          ownerId: "user_yaki",
          ownerName: "Yaki",
          projectId: "proj_p2p_launch",
          groupId: "grp_p2p_launch",
          visibility: "shared" as const,
          grants: [],
          content: "# Launch Checklist\n- Build DMG\n- Verify Iroh",
          createdBy: "person" as const,
          createdAt: now,
          updatedAt: now,
        },
      ],
      miniApps: [
        {
          id: "app_shared_launch_1",
          name: "发布看板",
          description: "共享发布状态页",
          kind: "url" as const,
          url: "https://status.example.com",
          projectId: "proj_p2p_launch",
          readDefaultAllow: true,
          writeRequiresConfirmCard: true,
          sessionSignedIn: true,
          updatedAt: now,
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

    const syncedDoc = snap.docs.find((d) => d.id === "doc_shared_launch_1");
    expect(syncedDoc).toBeDefined();
    expect(syncedDoc?.title).toBe("发布检查清单");
    expect(syncedDoc?.projectId).toBe("proj_p2p_launch");

    const syncedApp = snap.miniApps.find((a) => a.id === "app_shared_launch_1");
    expect(syncedApp).toBeDefined();
    expect(syncedApp?.name).toBe("发布看板");
    expect(syncedApp?.projectId).toBe("proj_p2p_launch");
    expect(syncedApp?.sessionSignedIn).toBe(false);

    const inviteInboxItem = (snap.inbox ?? []).find(
      (item) => item.kind === "group_invite" && item.groupId === "grp_p2p_launch",
    );
    expect(inviteInboxItem).toBeDefined();
    expect(inviteInboxItem?.syncedSummary).toContain("1 份文档");
    expect(inviteInboxItem?.syncedSummary).toContain("1 个应用");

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

    // Group remove sets removedByPeer = true, preserves history, appends system notice, and adds inbox item
    const remRes = sync.handleIncomingGroupRemove(
      { fromNodeId: inviterNodeId, fromName: "Yaki", groupId: "grp_p2p_launch" },
      inviterNodeId,
    );
    expect(remRes.ok).toBe(true);
    expect(remRes.removed).toBe(true);
    const snapAfterRemove = store.getSnapshot();
    const grpAfterRemove = snapAfterRemove.groups.find((g) => g.id === "grp_p2p_launch");
    expect(grpAfterRemove).toBeDefined();
    expect(grpAfterRemove?.memberFriendIds).not.toContain(inviterFriend!.id);
    expect(grpAfterRemove?.removedByPeer).toBe(true);
    expect(typeof grpAfterRemove?.removedAt).toBe("number");
    const msgsAfterRemove = snapAfterRemove.messagesByThread["thr_grp_p2p_launch"] ?? [];
    expect(msgsAfterRemove.some((m) => m.text === "Yaki 邀请你加入了群聊「产品发布群」")).toBe(true);
    expect(msgsAfterRemove.some((m) => m.role === "system" && m.text === "你已被移出群聊「产品发布群」")).toBe(true);
    const grpRemovedInbox = (snapAfterRemove.inbox ?? []).find(
      (item) => item.kind === "group_removed" && item.groupId === "grp_p2p_launch",
    );
    expect(grpRemovedInbox).toBeDefined();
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

    // Receive on a fresh peer store: unknown strangers are rejected first,
    // then once accepted as a friend, the inline image attachment hydrates to disk.
    const peerDir = fs.mkdtempSync(path.join(os.tmpdir(), "3pace-p2p-att-peer-"));
    const peerStore = new ThreePaceStore(peerDir);
    const peerSync = new P2pSyncCoordinator(peerStore);
    try {
      const rejectedStranger = peerSync.handleIncomingEnvelope(env!);
      expect(rejectedStranger.ok).toBe(false);

      peerStore.mutate("add_accepted_sender_friend", (ps) => {
        ps.friends.push({
          id: "fr_sender_a",
          name: "Alice",
          note: "",
          avatarUrl: null,
          irohNodeId: env!.fromNodeId,
          status: "online",
          dmThreadId: "th_dm_sender_a",
          addedAt: now,
          lastSeenAt: now,
        });
      });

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

  it("formal friend-request creates a pending InboxItem, accept creates Friend + DM thread, and friend-remove marks removedByPeer preserving history", async () => {
    const aliceNodeId = "iroh://alice-new-peer-8888?relay=https%3A%2F%2Frelay.example.com&name=Alice";
    const reqRes = sync.handleIncomingFriendRequest(
      {
        fromNodeId: aliceNodeId,
        fromName: "Alice",
        fromBio: "Product Designer",
        fromAvatarUrl: "data:image/png;base64,AAAA",
        greeting: "你好，我是 Alice！",
      },
      aliceNodeId,
    );
    expect(reqRes.ok).toBe(true);
    expect(reqRes.pending).toBe(true);
    expect(reqRes.inboxId).toBeDefined();

    // Duplicate request from same sender deduplicates pending inbox item
    const reqRes2 = sync.handleIncomingFriendRequest(
      {
        fromNodeId: aliceNodeId,
        fromName: "Alice",
        greeting: "再次打招呼",
      },
      aliceNodeId,
    );
    expect(reqRes2.ok).toBe(true);
    expect(reqRes2.inboxId).toBe(reqRes.inboxId);

    const snapPending = store.getSnapshot();
    expect(snapPending.friends.some((f) => f.name === "Alice")).toBe(false);
    const pendingItems = (snapPending.inbox ?? []).filter((i) => i.kind === "friend_request" && i.status === "pending");
    expect(pendingItems).toHaveLength(1);
    expect(pendingItems[0]!.fromName).toBe("Alice");
    expect(pendingItems[0]!.fromAvatarUrl).toBe("data:image/png;base64,AAAA");
    expect(pendingItems[0]!.greeting).toBe("再次打招呼");

    // Accepting creates Friend + DM thread and marks inbox item accepted & read
    const accRes = await sync.respondInboxItem(reqRes.inboxId!, "accept");
    expect(accRes.ok).toBe(true);
    expect(accRes.friend).toBeDefined();
    expect(accRes.threadId).toBeDefined();

    const snapAccepted = store.getSnapshot();
    const aliceFriend = snapAccepted.friends.find((f) => f.name === "Alice");
    expect(aliceFriend).toBeDefined();
    expect(aliceFriend?.status).toBe("online");
    expect(aliceFriend?.bio).toBe("Product Designer");
    expect(aliceFriend?.avatarUrl).toBe("data:image/png;base64,AAAA");
    expect(snapAccepted.threads.some((t) => t.id === aliceFriend!.dmThreadId && t.kind === "friend_dm")).toBe(true);
    const updatedInboxItem = (snapAccepted.inbox ?? []).find((i) => i.id === reqRes.inboxId);
    expect(updatedInboxItem?.status).toBe("accepted");
    expect(updatedInboxItem?.read).toBe(true);

    // Receiving friend-remove preserves Friend & DM history, sets removedByPeer = true, appends system notice, and adds inbox notice
    const prevMsgCount = (snapAccepted.messagesByThread[aliceFriend!.dmThreadId] ?? []).length;
    const remRes = sync.handleIncomingFriendRemove({ fromNodeId: aliceNodeId, fromName: "Alice" }, aliceNodeId);
    expect(remRes.ok).toBe(true);
    expect(remRes.removed).toBe(true);

    const snapRemoved = store.getSnapshot();
    const aliceAfterRemove = snapRemoved.friends.find((f) => f.id === aliceFriend!.id);
    expect(aliceAfterRemove).toBeDefined();
    expect(aliceAfterRemove?.removedByPeer).toBe(true);
    expect(typeof aliceAfterRemove?.removedAt).toBe("number");
    expect(aliceAfterRemove?.status).toBe("offline");

    const dmMsgs = snapRemoved.messagesByThread[aliceFriend!.dmThreadId] ?? [];
    expect(dmMsgs.length).toBe(prevMsgCount + 1);
    expect(dmMsgs[dmMsgs.length - 1]!.role).toBe("system");
    expect(dmMsgs[dmMsgs.length - 1]!.text).toBe("对方已与你解除好友关系");

    const friendRemovedInbox = (snapRemoved.inbox ?? []).find(
      (i) => i.kind === "friend_removed" && i.fromName === "Alice",
    );
    expect(friendRemovedInbox).toBeDefined();
  });

  it("mobile push dispatcher sends ONLY { pushToken, kind, threadId } (zero plaintext), removes 410 stale devices, and redacts tokens", async () => {
    expect(() =>
      registerMobilePushDevice(
        {
          deviceId: "bad-http",
          pushToken: "tok_1234567890",
          gatewayUrl: "http://insecure.example.com",
        },
        tmpDir,
      ),
    ).toThrow(/gatewayUrl/i);

    expect(() =>
      registerMobilePushDevice(
        {
          deviceId: "bad-token",
          pushToken: "   ",
          gatewayUrl: "https://push.example.com",
        },
        tmpDir,
      ),
    ).toThrow(/pushToken/i);

    const activeToken = "apns_live_token_abcdef123456";
    const staleToken = "apns_stale_token_999999deadbe";

    registerMobilePushDevice(
      {
        deviceId: "ios-active",
        deviceName: "Sen iPhone",
        pushToken: activeToken,
        gatewayUrl: "https://push.3pace.example/",
      },
      tmpDir,
    );
    registerMobilePushDevice(
      {
        deviceId: "ios-stale",
        deviceName: "Old iPhone",
        pushToken: staleToken,
        gatewayUrl: "http://127.0.0.1:19999/",
      },
      tmpDir,
    );

    expect(redactPushToken(activeToken)).toBe("...123456");
    expect(redactPushToken(activeToken)).not.toContain("apns_live_token");

    const calls: Array<{ url: string; body: Record<string, unknown> }> = [];
    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      calls.push({ url, body });
      if (body.pushToken === staleToken) {
        return new Response(null, { status: 410 });
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    };

    const res = await notifyPairedMobiles(
      { kind: "message", threadId: "thr_dm_fr_b" },
      { baseDir: tmpDir, fetchImpl: mockFetch },
    );

    expect(res.ok).toBe(true);
    expect(res.attempted).toBe(2);
    expect(res.delivered).toBe(1);
    expect(res.removedStale).toBe(1);
    expect(calls).toHaveLength(2);

    for (const call of calls) {
      expect(call.url).toMatch(/\/v1\/push$/);
      expect(Object.keys(call.body).sort()).toEqual(["kind", "pushToken", "threadId"]);
      expect(call.body.kind).toBe("message");
      expect(call.body.threadId).toBe("thr_dm_fr_b");
      expect(call.body.text).toBeUndefined();
      expect(call.body.message).toBeUndefined();
      expect(call.body.title).toBeUndefined();
    }

    // Stale 410 device must be automatically removed; active device remains with lastPushedAt
    const remaining = listMobilePushDevices(tmpDir);
    expect(remaining).toHaveLength(1);
    expect(remaining[0]!.deviceId).toBe("ios-active");
    expect(typeof remaining[0]!.lastPushedAt).toBe("number");
  });
});

describe("Friend QR card & mobile push HTTP endpoints", () => {
  let tmpDir: string;
  let srv: RunningThreePaceServer;

  beforeEach(async () => {
    process.env.THREE_PACE_TEST_MODE = "1";
    process.env.THREE_PACE_DEMO_SEED = "0";
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "3pace-qr-push-http-"));
    srv = await startThreePaceServer({ port: 0, host: "127.0.0.1", dataDir: tmpDir });
  });

  afterEach(async () => {
    await srv.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  async function api<T = Record<string, unknown>>(
    pathname: string,
    init?: RequestInit,
  ): Promise<{ status: number; body: T }> {
    const res = await fetch(`${srv.baseUrl}${pathname}`, {
      ...init,
      headers: {
        "Content-Type": "application/json",
        Origin: "http://localhost:15300",
        ...(init?.headers ?? {}),
      },
    });
    const body = (await res.json()) as T;
    return { status: res.status, body };
  }

  it("parses threepace://friend?... QR URIs cleanly with card or nodeId", () => {
    const shareCard =
      "iroh://peer-qr-node-001?relay=https%3A%2F%2Frelay.3pace.dev&addrs=10.0.0.2%3A9900&name=Alice";
    const uri = buildFriendQrUri({
      nodeId: "iroh://peer-qr-node-001",
      name: "Alice",
      shareCard,
    });
    expect(uri.startsWith("threepace://friend?")).toBe(true);

    const parsed = parsePeerCard(uri);
    expect(parsed.rawNodeId).toBe("peer-qr-node-001");
    expect(parsed.name).toBe("Alice");
    expect(parsed.relayUrl).toBe("https://relay.3pace.dev");
    expect(parsed.directAddrs).toEqual(["10.0.0.2:9900"]);

    const normalized = normalizeFriendInput(uri);
    expect(normalized.isFriendQrUri).toBe(true);
    expect(normalized.nodeId).toBe("iroh://peer-qr-node-001");
    expect(normalized.nodeCard).toContain("iroh://peer-qr-node-001?");
    expect(normalized.nodeCard).toContain("relay=");

    // nodeId-only URI without card param
    const minimalUri = "threepace://friend?nodeId=iroh%3A%2F%2Fpeer-min-002&name=Bob";
    const minNorm = normalizeFriendInput(minimalUri);
    expect(minNorm.isFriendQrUri).toBe(true);
    expect(minNorm.rawNodeId).toBe("peer-min-002");
    expect(minNorm.name).toBe("Bob");
    expect(minNorm.nodeCard).toBe("iroh://peer-min-002?name=Bob");
  });

  it("serves GET /api/p2p/my-card & /api/p2p/card with friendQrUri + SVG and handles threepace://friend lookup & request", async () => {
    const myCard = await api<{
      ok: boolean;
      nodeId: string;
      shareCard: string;
      friendQrUri: string;
      friendQrSvg: string;
    }>("/api/p2p/my-card");
    expect(myCard.status).toBe(200);
    expect(myCard.body.ok).toBe(true);
    expect(myCard.body.nodeId).toMatch(/^iroh:\/\//);
    expect(myCard.body.friendQrUri).toMatch(/^threepace:\/\/friend\?/);
    expect(myCard.body.friendQrSvg).toContain("<svg");

    const cardAlias = await api<{ ok: boolean; friendQrUri: string; friendQrSvg: string }>("/api/p2p/card");
    expect(cardAlias.status).toBe(200);
    expect(cardAlias.body.ok).toBe(true);
    expect(cardAlias.body.friendQrUri).toBe(myCard.body.friendQrUri);
    expect(cardAlias.body.friendQrSvg).toContain("<svg");

    const scannedUri = buildFriendQrUri({
      nodeId: "iroh://scanned-peer-node-777",
      name: "Scanned Friend",
      shareCard: "iroh://scanned-peer-node-777?relay=https%3A%2F%2Frelay.example.com&name=Scanned+Friend",
    });

    const lookup = await api<{
      ok: boolean;
      parsed?: { isFriendQrUri: boolean; nodeId: string; name: string | null; relayUrl: string | null };
    }>("/api/p2p/friends/lookup", {
      method: "POST",
      body: JSON.stringify({ uri: scannedUri, timeoutMs: 200 }),
    });
    expect(lookup.status).toBe(200);
    expect(lookup.body.parsed?.isFriendQrUri).toBe(true);
    expect(lookup.body.parsed?.nodeId).toBe("iroh://scanned-peer-node-777");
    expect(lookup.body.parsed?.name).toBe("Scanned Friend");
    expect(lookup.body.parsed?.relayUrl).toBe("https://relay.example.com");

    const reqAdd = await api<{
      ok: boolean;
      friend: Friend;
      alreadyExists: boolean;
      parsed: { isFriendQrUri: boolean; nodeId: string };
    }>("/api/p2p/friends/request", {
      method: "POST",
      body: JSON.stringify({ uri: scannedUri, greeting: "扫一扫加个好友" }),
    });
    expect(reqAdd.status).toBe(200);
    expect(reqAdd.body.ok).toBe(true);
    expect(reqAdd.body.alreadyExists).toBe(false);
    expect(reqAdd.body.friend.name).toBe("Scanned Friend");
    expect(reqAdd.body.friend.irohNodeId).toMatch(/^iroh:\/\/scanned-peer-node-777/);
    expect(reqAdd.body.parsed.isFriendQrUri).toBe(true);
  });

  it("supports complete mobile push lifecycle: register, status, test, DELETE /register, and POST /unregister", async () => {
    // Validation error returns 400
    const badReg = await api<{ ok: boolean; error?: string }>("/api/mobile/push/register", {
      method: "POST",
      body: JSON.stringify({
        deviceId: "ios-bad",
        pushToken: "tok_bad",
        gatewayUrl: "http://insecure.example.com",
      }),
    });
    expect(badReg.status).toBe(400);
    expect(badReg.body.ok).toBe(false);

    // 1. Register two devices (with optional platform, bundleId, sandbox)
    const reg1 = await api<{
      ok: boolean;
      device: {
        deviceId: string;
        deviceName: string;
        pushToken: string;
        gatewayUrl: string;
        platform?: string;
        bundleId?: string;
        sandbox?: boolean;
        registeredAt: number;
      };
    }>("/api/mobile/push/register", {
      method: "POST",
      body: JSON.stringify({
        deviceId: "ios-dev-1",
        deviceName: "Sen iPhone 16",
        pushToken: "apns_secret_token_111111aaaaaa",
        gatewayUrl: "https://push.3pace.example",
        platform: "ios",
        bundleId: "com.3pace.mobile",
        sandbox: true,
      }),
    });
    expect(reg1.status).toBe(200);
    expect(reg1.body.ok).toBe(true);
    expect(reg1.body.device.pushToken).toBe("...aaaaaa");
    expect(reg1.body.device.platform).toBe("ios");
    expect(reg1.body.device.bundleId).toBe("com.3pace.mobile");
    expect(reg1.body.device.sandbox).toBe(true);

    const reg2 = await api<{ ok: boolean }>("/api/mobile/push/register", {
      method: "POST",
      body: JSON.stringify({
        deviceId: "ios-dev-2",
        deviceName: "Sen iPad",
        pushToken: "apns_secret_token_222222bbbbbb",
        gatewayUrl: "https://push.3pace.example",
        platform: "ios",
        sandbox: false,
      }),
    });
    expect(reg2.status).toBe(200);
    expect(reg2.body.ok).toBe(true);

    // 2. GET /api/mobile/push/status
    const status = await api<{
      ok: boolean;
      count: number;
      registeredCount: number;
      devices: Array<{ deviceId: string; pushToken: string; registeredAt: number; gatewayUrl: string }>;
    }>("/api/mobile/push/status");
    expect(status.status).toBe(200);
    expect(status.body.ok).toBe(true);
    expect(status.body.count).toBe(2);
    expect(status.body.registeredCount).toBe(2);
    expect(status.body.devices.map((d) => d.pushToken)).toEqual(["...aaaaaa", "...bbbbbb"]);

    // 3. POST /api/mobile/push/test
    const testPush = await api<{
      ok: boolean;
      attempted: number;
      delivered: number;
      removedStale: number;
    }>("/api/mobile/push/test", { method: "POST", body: "{}" });
    expect(testPush.status).toBe(200);
    expect(testPush.body.ok).toBe(true);
    expect(typeof testPush.body.attempted).toBe("number");
    expect(typeof testPush.body.delivered).toBe("number");
    expect(typeof testPush.body.removedStale).toBe("number");

    // 4. DELETE /api/mobile/push/register by deviceId
    const delByDevice = await api<{ ok: boolean; removed: boolean; removedCount: number }>(
      "/api/mobile/push/register",
      {
        method: "DELETE",
        body: JSON.stringify({ deviceId: "ios-dev-1" }),
      },
    );
    expect(delByDevice.status).toBe(200);
    expect(delByDevice.body.ok).toBe(true);
    expect(delByDevice.body.removed).toBe(true);
    expect(delByDevice.body.removedCount).toBe(1);

    // 5. POST /api/mobile/push/unregister by pushToken
    const unregByToken = await api<{ ok: boolean; removed: boolean; removedCount: number }>(
      "/api/mobile/push/unregister",
      {
        method: "POST",
        body: JSON.stringify({ pushToken: "apns_secret_token_222222bbbbbb" }),
      },
    );
    expect(unregByToken.status).toBe(200);
    expect(unregByToken.body.ok).toBe(true);
    expect(unregByToken.body.removed).toBe(true);
    expect(unregByToken.body.removedCount).toBe(1);

    // Confirm 0 devices remain
    const statusAfter = await api<{ ok: boolean; count: number; devices: unknown[] }>("/api/mobile/push/status");
    expect(statusAfter.status).toBe(200);
    expect(statusAfter.body.count).toBe(0);
    expect(statusAfter.body.devices).toHaveLength(0);
  });

  it("root-fixes P2P team/group/bot sync: project invite never auto-creates groups, no loopback inbox invites, remote friend bots are read-only (403 on PATCH/DELETE) while local bots can still join groups", async () => {
    const sync = new P2pSyncCoordinator(srv.store);
    const now = Date.now();
    const yakiNodeId = "iroh://yaki-peer-node-5555?relay=https%3A%2F%2Frelay.example.com&name=Yaki";

    // Seed local identity, accepted friend Yaki, a local bot, an existing local project ("3pace"), and an existing local group
    srv.store.mutate("seed_p2p_4bugs_fixture", (snap) => {
      snap.me.irohNodeId = "iroh://sen-local-node-1111";
      snap.me.name = "Sen";
      snap.friends.push({
        id: "fr_yaki_peer",
        name: "Yaki",
        note: "",
        avatarUrl: null,
        irohNodeId: yakiNodeId,
        status: "online",
        dmThreadId: "thr_dm_fr_yaki_peer",
        addedAt: now,
      });
      snap.bots.push({
        id: "bot_sen_local",
        name: "SenLocalBot",
        title: "Sen 的本地助手",
        ownerId: snap.me.id,
        ownerName: "Sen",
        ownerDeviceName: snap.me.deviceName,
        engine: "claude",
        model: "claude-opus-4-6",
        memoryGeneral: "",
        memoryOwnerPrivate: "",
        systemPrompt: "",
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
        dmThreadId: "thr_bot_sen_local",
        createdAt: now,
      });
      snap.projects.push({
        id: "proj_my_3pace",
        name: "3pace",
        description: "我自己的项目",
        sharedMarkdown: "# 3pace",
        memberFriendIds: [],
        botIds: ["bot_sen_local"],
        memberBotIds: ["bot_sen_local"],
        contentPolicy: {
          allowMemberDocEdit: true,
          allowMemberSheetWrite: true,
          allowMemberMiniAppWrite: false,
          allowMemberExport: false,
          allowExternalShare: false,
        },
        createdAt: now,
        updatedAt: now,
      });
      snap.groups.push({
        id: "grp_my_existing",
        name: "已有项目群",
        projectId: "proj_my_3pace",
        memberFriendIds: [],
        memberBotIds: ["bot_sen_local"],
        defaultResponder: { kind: "auto" },
        workflowMode: "chat",
        threadId: "thr_grp_my_existing",
        createdAt: now,
      });
      snap.threads.push({
        id: "thr_grp_my_existing",
        kind: "group",
        targetId: "grp_my_existing",
        title: "已有项目群",
        projectId: "proj_my_3pace",
        projectName: "3pace",
        pinned: false,
        hidden: false,
        unreadCount: 0,
        lastMessagePreview: "",
        lastMessageAt: now,
      });
      snap.messagesByThread.thr_grp_my_existing = [];
    });

    // Bug 1: Incoming project invite with bundled groups must NOT auto-create or force-join groups,
    // while upserting the project and Yaki's remote bot as isRemoteFriendBot: true
    const projInvRes = sync.handleIncomingProjectInvite(
      {
        inviter: { nodeId: yakiNodeId, name: "Yaki", relayUrl: "https://relay.example.com", directAddrs: [] },
        project: {
          id: "proj_yaki_team",
          name: "Yaki 设计团队",
          description: "团队空间",
          sharedMarkdown: "# Team Rules",
          botIds: ["bot_yaki_designer"],
        },
        groups: [
          {
            id: "grp_uninvited_secret",
            name: "未受邀的内部群",
            threadId: "thr_grp_uninvited_secret",
            projectId: "proj_yaki_team",
            memberBotIds: ["bot_yaki_designer"],
          },
        ],
        botProfiles: [
          {
            id: "bot_yaki_designer",
            name: "Yaki DesignBot",
            title: "UI 设计专家",
            ownerId: "user_yaki",
            ownerName: "Yaki",
            ownerNodeId: "yaki-peer-node-5555",
            engine: "gemini",
            model: "gemini-2.5-pro",
            avatarColor: "violet",
            avatarShape: "hexagon",
          },
        ],
      },
      yakiNodeId,
    );
    expect(projInvRes.ok).toBe(true);
    expect(projInvRes.groupIds).toEqual([]);

    const snapAfterProj = srv.store.getSnapshot();
    expect(snapAfterProj.projects.some((p) => p.id === "proj_yaki_team")).toBe(true);
    expect(snapAfterProj.groups.some((g) => g.id === "grp_uninvited_secret")).toBe(false);
    expect(snapAfterProj.threads.some((t) => t.id === "thr_grp_uninvited_secret")).toBe(false);

    // Bug 3: Yaki's bot is immediately visible in snap.bots with isRemoteFriendBot: true
    const yakiBot = snapAfterProj.bots.find((b) => b.id === "bot_yaki_designer");
    expect(yakiBot).toBeDefined();
    expect(yakiBot?.isRemoteFriendBot).toBe(true);
    expect(yakiBot?.ownerNodeId).toBe("yaki-peer-node-5555");
    expect(yakiBot?.ownerName).toBe("Yaki");
    expect(yakiBot?.model).toBe("gemini-2.5-pro");
    expect(yakiBot?.engine).toBe("gemini");

    // Bug 2: Receiving a loopback project invite for our OWN existing project "proj_my_3pace"
    // or existing group "grp_my_existing" must silently merge WITHOUT creating an Inbox invite notification
    const inboxCountBeforeLoopback = (srv.store.getSnapshot().inbox ?? []).length;
    const loopbackProjRes = sync.handleIncomingProjectInvite(
      {
        inviter: { nodeId: yakiNodeId, name: "Yaki", relayUrl: null, directAddrs: [] },
        project: {
          id: "proj_my_3pace",
          name: "3pace",
          description: "同步更新",
          sharedMarkdown: "# 3pace updated",
          botIds: ["bot_yaki_designer"],
        },
        groups: [],
        botProfiles: [],
      },
      yakiNodeId,
    );
    expect(loopbackProjRes.ok).toBe(true);
    expect((srv.store.getSnapshot().inbox ?? []).length).toBe(inboxCountBeforeLoopback);

    const loopbackGrpRes = sync.handleIncomingGroupInvite(
      {
        inviter: { nodeId: yakiNodeId, name: "Yaki", relayUrl: null, directAddrs: [] },
        group: {
          id: "grp_my_existing",
          name: "已有项目群",
          threadId: "thr_grp_my_existing",
          projectId: "proj_my_3pace",
          memberBotIds: ["bot_yaki_designer"],
        },
        botProfiles: [],
      },
      yakiNodeId,
    );
    expect(loopbackGrpRes.ok).toBe(true);
    expect((srv.store.getSnapshot().inbox ?? []).length).toBe(inboxCountBeforeLoopback);
    // Preserves BOTH existing local bot AND incoming remote bot
    const mergedExistingGrp = srv.store.getSnapshot().groups.find((g) => g.id === "grp_my_existing")!;
    expect(mergedExistingGrp.memberBotIds).toContain("bot_sen_local");
    expect(mergedExistingGrp.memberBotIds).toContain("bot_yaki_designer");

    // Stray "协作群" or missing group name must be rejected
    const strayGrpRes = sync.handleIncomingGroupInvite(
      {
        inviter: { nodeId: yakiNodeId, name: "Yaki", relayUrl: null, directAddrs: [] },
        group: { id: "grp_stray", name: "协作群", threadId: "thr_grp_stray", memberBotIds: [] },
        botProfiles: [],
      },
      yakiNodeId,
    );
    expect(strayGrpRes.ok).toBe(false);
    expect(srv.store.getSnapshot().groups.some((g) => g.id === "grp_stray")).toBe(false);

    // Bug 1 in handleIncomingReconcile: ONLY groups where friend is explicitly in memberFriendIds are returned,
    // and project payloads in reconcile always have groups: []
    const yakiFriend = srv.store.getSnapshot().friends.find((f) => f.name === "Yaki")!;
    srv.store.mutate("add_private_project_group", (snap) => {
      snap.projects.find((p) => p.id === "proj_my_3pace")!.memberFriendIds = [yakiFriend.id];
      snap.groups.find((g) => g.id === "grp_my_existing")!.memberFriendIds = [yakiFriend.id];
      snap.groups.push({
        id: "grp_private_inside_3pace",
        name: "3pace 内部私密群",
        projectId: "proj_my_3pace",
        memberFriendIds: [], // Yaki is NOT a member!
        memberBotIds: ["bot_sen_local"],
        defaultResponder: { kind: "auto" },
        workflowMode: "chat",
        threadId: "thr_grp_private_inside_3pace",
        createdAt: now,
      });
    });
    const recBundle = sync.handleIncomingReconcile({ fromNodeId: yakiNodeId, sinceTs: 0 }, yakiNodeId);
    expect(recBundle.isFriend).toBe(true);
    expect(recBundle.groups.map((g) => g.group.id)).toContain("grp_my_existing");
    expect(recBundle.groups.map((g) => g.group.id)).not.toContain("grp_private_inside_3pace");
    const recProj3pace = recBundle.projects.find((p) => p.project.id === "proj_my_3pace");
    expect(recProj3pace).toBeDefined();
    expect(recProj3pace?.groups).toEqual([]);
    expect(recProj3pace?.botProfiles.some((bp) => bp.id === "bot_sen_local" && bp.model === "claude-opus-4-6")).toBe(true);

    // Bug 3 HTTP protection: PATCH & DELETE /api/bots/:id reject remote friend bot with 403
    const patchRemote = await api<{ ok: boolean; error?: string }>("/api/bots/bot_yaki_designer", {
      method: "PATCH",
      body: JSON.stringify({ name: "HackedBot" }),
    });
    expect(patchRemote.status).toBe(403);
    expect(patchRemote.body.ok).toBe(false);
    expect(patchRemote.body.error).toContain("这是好友的机器人");

    const delRemote = await api<{ ok: boolean; error?: string }>("/api/bots/bot_yaki_designer", {
      method: "DELETE",
    });
    expect(delRemote.status).toBe(403);
    expect(delRemote.body.ok).toBe(false);
    expect(delRemote.body.error).toContain("这是好友的机器人");
    expect(srv.store.getSnapshot().bots.some((b) => b.id === "bot_yaki_designer")).toBe(true);

    // Local user CAN still add/remove their own local bots in any shared group via PATCH /api/groups/:groupId
    const removeLocalFromGrp = await api<{ ok: boolean; group: Group }>("/api/groups/grp_my_existing", {
      method: "PATCH",
      body: JSON.stringify({ memberBotIds: ["bot_yaki_designer"] }),
    });
    expect(removeLocalFromGrp.status).toBe(200);
    expect(removeLocalFromGrp.body.group.memberBotIds).toEqual(["bot_yaki_designer"]);

    const addLocalBackToGrp = await api<{ ok: boolean; group: Group }>("/api/groups/grp_my_existing", {
      method: "PATCH",
      body: JSON.stringify({ memberBotIds: ["bot_yaki_designer", "bot_sen_local"] }),
    });
    expect(addLocalBackToGrp.status).toBe(200);
    expect(addLocalBackToGrp.body.group.memberBotIds).toEqual(["bot_yaki_designer", "bot_sen_local"]);

    sync.stopBackgroundPullSync();
  });
});
