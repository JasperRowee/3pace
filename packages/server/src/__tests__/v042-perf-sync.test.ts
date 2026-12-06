import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Message } from "@3pace/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { externalizeInlineAvatar } from "../attachments.ts";
import { ThreePaceStore } from "../db.ts";
import { startThreePaceServer } from "../index.ts";
import { P2pSyncCoordinator } from "../p2p/sync.ts";

function makeLargeDataUrl(ext: "png" | "jpeg" | "webp" | "gif" = "png", seedByte = 0x42, rawSize = 4096): string {
  const buf = Buffer.alloc(rawSize, seedByte);
  // Make the first few bytes recognizable
  buf[0] = 0x89;
  buf[1] = 0x50;
  buf[2] = 0x4e;
  buf[3] = 0x47;
  return `data:image/${ext};base64,${buf.toString("base64")}`;
}

describe("v0.4.2 Server Performance & Sync Root-Cause Fixes", () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "3pace-v042-perf-sync-"));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  describe("Fix 1: Differential SQLite Persistence", () => {
    it("only writes changed entities, messages, and kv entries on incremental mutate()", () => {
      const store = new ThreePaceStore(tmpDir);
      try {
        const initStats = store.getPersistenceStats();
        expect(initStats.totalFullCommits).toBe(1);
        expect(initStats.totalDifferentialCommits).toBe(0);

        const threadId = "th_diff_test_1";
        store.mutate("seed_thread", (snap) => {
          snap.threads.push({
            id: threadId,
            kind: "bot_dm",
            targetId: "bot_1",
            title: "Diff Thread",
            pinned: false,
            hidden: false,
            unreadCount: 0,
            lastMessagePreview: "",
            lastMessageAt: Date.now() - 1000,
          });
          snap.messagesByThread[threadId] = [];
        });

        // Add 1 message and update 1 thread
        const newMsgId = "msg_diff_only_1";
        store.mutate("add_single_message", (snap) => {
          const thr = snap.threads.find((t) => t.id === threadId)!;
          thr.lastMessagePreview = "Hello differential SQLite!";
          thr.lastMessageAt = Date.now();
          (snap.messagesByThread[threadId] ??= []).push({
            id: newMsgId,
            threadId,
            role: "user",
            kind: "text",
            senderName: "Tester",
            text: "Hello differential SQLite!",
            createdAt: Date.now(),
          });
        });

        const stats1 = store.getPersistenceStats();
        expect(stats1.totalDifferentialCommits).toBe(2);
        expect(stats1.lastKvWritten).toBe(0);
        expect(stats1.lastEntitiesWritten).toBe(1);
        expect(stats1.lastEntitiesDeleted).toBe(0);
        expect(stats1.lastMessagesWritten).toBe(1);
        expect(stats1.lastMessagesDeleted).toBe(0);

        // No-op mutate writes zero rows across all tables
        store.mutate("noop_mutation", () => {});
        const stats2 = store.getPersistenceStats();
        expect(stats2.totalDifferentialCommits).toBe(3);
        expect(stats2.lastKvWritten).toBe(0);
        expect(stats2.lastEntitiesWritten).toBe(0);
        expect(stats2.lastEntitiesDeleted).toBe(0);
        expect(stats2.lastMessagesWritten).toBe(0);
        expect(stats2.lastMessagesDeleted).toBe(0);

        // Delete the added message: only 1 message deleted, 0 rewritten
        store.mutate("delete_single_message", (snap) => {
          snap.messagesByThread[threadId] = (snap.messagesByThread[threadId] ?? []).filter(
            (m) => m.id !== newMsgId,
          );
        });
        const stats3 = store.getPersistenceStats();
        expect(stats3.lastMessagesDeleted).toBe(1);
        expect(stats3.lastMessagesWritten).toBe(0);
        expect(stats3.lastEntitiesWritten).toBe(0);
      } finally {
        store.close();
      }

      // Reload from disk and verify differential persistence survived restart accurately
      const reopened = new ThreePaceStore(tmpDir);
      try {
        const snap = reopened.getSnapshot();
        const allMsgs = Object.values(snap.messagesByThread).flat();
        expect(allMsgs.some((m) => m.id === "msg_diff_only_1")).toBe(false);

        // First mutation after reopen should ALREADY use differential persistence (primed on load)
        reopened.mutate("post_reopen_single_kv", (s) => {
          s.me.name = "Differential Verified";
        });
        const postStats = reopened.getPersistenceStats();
        expect(postStats.totalDifferentialCommits).toBe(1);
        expect(postStats.totalFullCommits).toBe(0);
        expect(postStats.lastKvWritten).toBe(1);
        expect(postStats.lastEntitiesWritten).toBe(0);
        expect(postStats.lastMessagesWritten).toBe(0);
      } finally {
        reopened.close();
      }
    });

    it("invalidates caches on transaction rollback and self-heals on next commit", () => {
      const store = new ThreePaceStore(tmpDir);
      try {
        const threadId = "th_rollback_test";
        store.mutate("seed_thread", (snap) => {
          snap.threads.push({
            id: threadId,
            kind: "bot_dm",
            targetId: "bot_1",
            title: "Rollback Thread",
            pinned: false,
            hidden: false,
            unreadCount: 0,
            lastMessagePreview: "",
            lastMessageAt: Date.now(),
          });
          snap.messagesByThread[threadId] = [];
        });

        // Inject a failing SQLite trigger on messages to force a rollback
        const rawDb = (store as unknown as { db: DatabaseSync }).db;
        rawDb.exec(`
          CREATE TRIGGER fail_msg_insert BEFORE INSERT ON messages
          WHEN NEW.id = 'msg_trigger_fail'
          BEGIN
            SELECT RAISE(ABORT, 'simulated failure');
          END;
        `);

        expect(() => {
          store.mutate("should_rollback", (snap) => {
            (snap.messagesByThread[threadId] ??= []).push({
              id: "msg_trigger_fail",
              threadId,
              role: "user",
              kind: "text",
              senderName: "Tester",
              text: "boom",
              createdAt: Date.now(),
            });
          });
        }).toThrow(/simulated failure/);

        // Snapshot in memory must not contain the failed message
        expect(store.getSnapshot().messagesByThread[threadId]?.some((m) => m.id === "msg_trigger_fail")).toBe(false);

        // Drop the trigger and perform a valid mutation — should self-heal with a full commit, then resume differential
        rawDb.exec("DROP TRIGGER fail_msg_insert;");
        store.mutate("self_heal_write", (snap) => {
          (snap.messagesByThread[threadId] ??= []).push({
            id: "msg_after_heal",
            threadId,
            role: "user",
            kind: "text",
            senderName: "Tester",
            text: "recovered",
            createdAt: Date.now(),
          });
        });
        const healStats = store.getPersistenceStats();
        expect(healStats.totalFullCommits).toBe(2);

        // Next mutation should be differential again
        store.mutate("post_heal_diff", (snap) => {
          snap.me.bio = "Back to differential";
        });
        const nextStats = store.getPersistenceStats();
        expect(nextStats.lastKvWritten).toBe(1);
        expect(nextStats.lastEntitiesWritten).toBe(0);
        expect(nextStats.lastMessagesWritten).toBe(0);
      } finally {
        store.close();
      }
    });
  });

  describe("Fix 2: Externalize Inline Base64 Avatars", () => {
    it("externalizes >2048-char data:image URLs to deduplicated files and leaves short/non-data URLs untouched", () => {
      const shortDataUrl = "data:image/png;base64,AAAA";
      expect(externalizeInlineAvatar(tmpDir, shortDataUrl)).toBe(shortDataUrl);
      expect(externalizeInlineAvatar(tmpDir, "https://example.com/a.png")).toBe("https://example.com/a.png");
      expect(externalizeInlineAvatar(tmpDir, null)).toBeNull();
      expect(externalizeInlineAvatar(tmpDir, undefined)).toBeUndefined();

      const bigPng = makeLargeDataUrl("png", 0x33, 4096);
      const url1 = externalizeInlineAvatar(tmpDir, bigPng);
      expect(url1).toMatch(/^\/api\/attachments\/avatar-[0-9a-f]{16}\.png$/);

      // Deduplication: identical content returns same URL without rewriting
      const url2 = externalizeInlineAvatar(tmpDir, bigPng);
      expect(url2).toBe(url1);

      const fileName = url1.replace("/api/attachments/", "");
      const filePath = path.join(tmpDir, "attachments", fileName);
      expect(fs.existsSync(filePath)).toBe(true);
      expect(fs.statSync(filePath).size).toBe(4096);

      // JPEG normalizes to .jpg
      const bigJpeg = makeLargeDataUrl("jpeg", 0x55, 3000);
      const jpegUrl = externalizeInlineAvatar(tmpDir, bigJpeg);
      expect(jpegUrl).toMatch(/^\/api\/attachments\/avatar-[0-9a-f]{16}\.jpg$/);
    });

    it("migrates inline base64 avatars on store boot across me, friends, bots, threads, groups, and messages", () => {
      const store1 = new ThreePaceStore(tmpDir);
      const meDataUrl = makeLargeDataUrl("png", 0x11, 4096);
      const friendDataUrl = makeLargeDataUrl("jpeg", 0x22, 4096);
      const botDataUrl = makeLargeDataUrl("webp", 0x33, 4096);
      const msgDataUrl = makeLargeDataUrl("gif", 0x44, 4096);

      // Write raw inline data URLs directly into the DB to simulate a pre-migration legacy DB
      const threadId = "th_legacy_avatar_test";
      store1.mutate("seed_legacy_inline_avatars", (snap) => {
        snap.me.avatarUrl = meDataUrl;
        snap.threads.push({
          id: threadId,
          kind: "bot_dm",
          targetId: "bot_1",
          title: "Legacy Thread",
          pinned: false,
          hidden: false,
          unreadCount: 0,
          lastMessagePreview: "",
          lastMessageAt: Date.now(),
        });
        snap.friends.push({
          id: "fr_legacy_avatar",
          name: "Legacy Friend",
          note: "",
          avatarUrl: friendDataUrl,
          irohNodeId: "iroh://legacy-friend-0001",
          status: "online",
          dmThreadId: "th_dm_legacy_friend",
          addedAt: Date.now(),
        });
        snap.bots.push({
          id: "bot_legacy_avatar",
          name: "Legacy Bot",
          title: "Tester",
          ownerId: snap.me.id,
          ownerName: snap.me.name,
          ownerDeviceName: "Mac",
          engine: "claude",
          model: "claude-sonnet-4-6",
          avatarUrl: botDataUrl,
          memoryGeneral: "",
          memoryOwnerPrivate: "",
          systemPrompt: "Test",
          callPolicy: {
            allowedCallers: ["*"],
            allowChatAndRead: true,
            allowDocAndSheetWrite: false,
            allowShellExecution: false,
            allowMiniAppWrite: false,
            allowBrowserControl: false,
            exposeOwnerPrivateMemoryInGroups: false,
          },
          skillIds: [],
          busy: false,
          dmThreadId: "th_dm_bot_legacy",
          createdAt: Date.now(),
        });
        (snap.messagesByThread[threadId] ??= []).push({
          id: "msg_legacy_avatar",
          threadId,
          role: "bot",
          kind: "text",
          senderName: "Legacy Sender",
          senderAvatarUrl: msgDataUrl,
          text: "Old message with 72KB inline avatar",
          createdAt: Date.now(),
        });
      });
      store1.close();

      // Reopen store: boot migration must externalize all inline avatars and persist cleaned rows
      const store2 = new ThreePaceStore(tmpDir);
      try {
        const snap = store2.getSnapshot();
        expect(snap.me.avatarUrl).toMatch(/^\/api\/attachments\/avatar-[0-9a-f]{16}\.png$/);
        const friend = snap.friends.find((f) => f.id === "fr_legacy_avatar");
        expect(friend?.avatarUrl).toMatch(/^\/api\/attachments\/avatar-[0-9a-f]{16}\.jpg$/);
        expect(snap.bots[0]?.avatarUrl).toMatch(/^\/api\/attachments\/avatar-[0-9a-f]{16}\.webp$/);
        const msg = snap.messagesByThread[threadId]?.find((m) => m.id === "msg_legacy_avatar");
        expect(msg?.senderAvatarUrl).toMatch(/^\/api\/attachments\/avatar-[0-9a-f]{16}\.gif$/);

        // Verify SQLite itself no longer stores the giant base64 strings
        const rawDb = new DatabaseSync(store2.dbPath);
        try {
          const meRow = rawDb.prepare("SELECT value_json FROM kv_state WHERE key = 'me'").get() as { value_json: string };
          expect(meRow.value_json).not.toContain("data:image/");
          const msgRow = rawDb.prepare("SELECT data_json FROM messages WHERE id = 'msg_legacy_avatar'").get() as {
            data_json: string;
          };
          expect(msgRow.data_json).not.toContain("data:image/");
        } finally {
          rawDb.close();
        }
      } finally {
        store2.close();
      }
    });

    it("externalizes inline avatars on incoming P2P friend requests, accepts, profile updates, and message envelopes", () => {
      const store = new ThreePaceStore(tmpDir);
      const sync = new P2pSyncCoordinator(store);
      try {
        const peerA = "iroh://peer-avatar-a-0001";
        const peerB = "iroh://peer-avatar-b-0002";

        // 1. handleIncomingFriendRequest
        const reqRes = sync.handleIncomingFriendRequest(
          {
            fromNodeId: peerA,
            fromName: "Alice",
            fromAvatarUrl: makeLargeDataUrl("png", 0x61, 4096),
            greeting: "Hi!",
          },
          peerA,
        );
        expect(reqRes.ok).toBe(true);
        const inboxReq = store.getSnapshot().inbox?.find((item) => item.fromNodeId?.includes("peer-avatar-a-0001"));
        expect(inboxReq?.fromAvatarUrl).toMatch(/^\/api\/attachments\/avatar-[0-9a-f]{16}\.png$/);

        // 2. handleIncomingFriendAccept
        const accRes = sync.handleIncomingFriendAccept(
          {
            fromNodeId: peerB,
            fromName: "Bob",
            fromAvatarUrl: makeLargeDataUrl("jpeg", 0x62, 4096),
          },
          peerB,
        );
        expect(accRes.ok).toBe(true);
        const friendB = store.getSnapshot().friends.find((f) => f.irohNodeId?.includes("peer-avatar-b-0002"));
        expect(friendB?.avatarUrl).toMatch(/^\/api\/attachments\/avatar-[0-9a-f]{16}\.jpg$/);

        // 3. handleIncomingProfileUpdate
        const profRes = sync.handleIncomingProfileUpdate(
          {
            fromNodeId: peerB,
            name: "Bob Updated",
            avatarUrl: makeLargeDataUrl("webp", 0x63, 4096),
          },
          peerB,
        );
        expect(profRes.ok).toBe(true);
        expect(profRes.updated).toBe(true);
        expect(profRes.friend?.avatarUrl).toMatch(/^\/api\/attachments\/avatar-[0-9a-f]{16}\.webp$/);

        // 4. handleIncomingEnvelope
        const envRes = sync.handleIncomingEnvelope({
          fromNodeId: peerB,
          fromName: "Bob Updated",
          threadId: friendB!.dmThreadId,
          threadKind: "friend_dm",
          message: {
            id: "msg_p2p_inline_avatar",
            threadId: friendB!.dmThreadId,
            role: "user",
            kind: "text",
            senderName: "Bob Updated",
            senderAvatarUrl: makeLargeDataUrl("png", 0x64, 4096),
            text: "Hello with inline avatar",
            createdAt: Date.now(),
          },
        });
        expect(envRes.ok).toBe(true);
        const storedMsg = store
          .getSnapshot()
          .messagesByThread[friendB!.dmThreadId]?.find((m) => m.id === "msg_p2p_inline_avatar");
        expect(storedMsg?.senderAvatarUrl).toMatch(/^\/api\/attachments\/avatar-[0-9a-f]{16}\.(png|webp)$/);
        expect(storedMsg?.senderAvatarUrl).not.toContain("data:image/");
      } finally {
        store.close();
      }
    });
  });

  describe("Fix 3: Slim /api/bootstrap?slim=1 & /api/threads/:id/messages?limit=50", () => {
    it("trims messagesByThread to top 10 active threads x latest 15 messages and strips heavy skill bodies in slim=1", async () => {
      const app = await startThreePaceServer({ dataDir: tmpDir, port: 0, host: "127.0.0.1" });
      try {
        const baseTs = Date.now() - 100_000;
        // Seed 14 threads with 60 messages each and a skill with a large contentMd body
        app.store.mutate("seed_14_threads", (snap) => {
          snap.threads = [];
          snap.messagesByThread = {};
          for (let tIdx = 0; tIdx < 14; tIdx += 1) {
            const threadId = `th_perf_${String(tIdx).padStart(2, "0")}`;
            const lastAt = baseTs + tIdx * 1000;
            snap.threads.push({
              id: threadId,
              kind: "bot_dm",
              targetId: "bot_1",
              title: `Thread ${tIdx}`,
              pinned: false,
              hidden: false,
              unreadCount: 0,
              lastMessagePreview: `Last msg ${tIdx}`,
              lastMessageAt: lastAt,
            });
            const msgs: Message[] = [];
            for (let mIdx = 0; mIdx < 60; mIdx += 1) {
              msgs.push({
                id: `msg_${tIdx}_${mIdx}`,
                threadId,
                role: "user",
                kind: "text",
                senderName: "Tester",
                text: `Message ${mIdx} in thread ${tIdx}`,
                createdAt: lastAt - (60 - mIdx) * 10,
              });
            }
            snap.messagesByThread[threadId] = msgs;
          }
          snap.skills = [
            {
              id: "sk_huge",
              name: "Huge Skill",
              slug: "huge-skill",
              description: "A skill with a huge markdown prompt",
              version: "1.0.0",
              author: "3pace",
              installed: true,
              category: "架构规划",
              contentMd: "X".repeat(50_000),
              updatedAt: Date.now(),
            },
          ];
        });

        // 1. Full /api/bootstrap keeps all 14 threads x 60 messages and full skill contentMd
        const fullRes = await fetch(`${app.baseUrl}/api/bootstrap`);
        expect(fullRes.status).toBe(200);
        const fullBody = (await fullRes.json()) as {
          messagesByThread: Record<string, Message[]>;
          skills: Array<{ id: string; contentMd: string }>;
        };
        expect(fullBody.messagesByThread["th_perf_00"]).toHaveLength(60);
        expect(fullBody.messagesByThread["th_perf_13"]).toHaveLength(60);
        expect(fullBody.skills[0]!.contentMd.length).toBe(50_000);

        // 2. Slim /api/bootstrap?slim=1 keeps top 10 most recent threads (04..13) with latest 15 messages, older threads (00..03) empty
        const slimRes = await fetch(`${app.baseUrl}/api/bootstrap?slim=1`);
        expect(slimRes.status).toBe(200);
        const slimBody = (await slimRes.json()) as {
          threads: Array<{ id: string }>;
          messagesByThread: Record<string, Message[]>;
          skills: Array<{ id: string; name: string; slug: string; contentMd: string }>;
        };
        expect(slimBody.threads).toHaveLength(14);
        for (let tIdx = 0; tIdx < 4; tIdx += 1) {
          const tid = `th_perf_${String(tIdx).padStart(2, "0")}`;
          expect(slimBody.messagesByThread[tid]).toEqual([]);
        }
        for (let tIdx = 4; tIdx < 14; tIdx += 1) {
          const tid = `th_perf_${String(tIdx).padStart(2, "0")}`;
          expect(slimBody.messagesByThread[tid]).toHaveLength(15);
          // Must be the LATEST 15 messages (45..59)
          expect(slimBody.messagesByThread[tid]![0]!.id).toBe(`msg_${tIdx}_45`);
          expect(slimBody.messagesByThread[tid]![14]!.id).toBe(`msg_${tIdx}_59`);
        }
        // Skill metadata preserved, huge prompt body stripped
        expect(slimBody.skills[0]!.id).toBe("sk_huge");
        expect(slimBody.skills[0]!.name).toBe("Huge Skill");
        expect(slimBody.skills[0]!.contentMd).toBe("");

        // 3. On-demand /api/threads/:threadId/messages?limit=50 returns latest 50 messages cleanly
        const msgsRes = await fetch(`${app.baseUrl}/api/threads/th_perf_00/messages?limit=50`);
        expect(msgsRes.status).toBe(200);
        const msgsBody = (await msgsRes.json()) as {
          ok: boolean;
          threadId: string;
          count: number;
          messages: Message[];
        };
        expect(msgsBody.ok).toBe(true);
        expect(msgsBody.threadId).toBe("th_perf_00");
        expect(msgsBody.count).toBe(50);
        expect(msgsBody.messages).toHaveLength(50);
        expect(msgsBody.messages[0]!.id).toBe("msg_0_10");
        expect(msgsBody.messages[49]!.id).toBe("msg_0_59");

        // 4. Externalized avatar file is servable via GET /api/attachments/avatar-<hash>.<ext>
        const avatarUrl = externalizeInlineAvatar(tmpDir, makeLargeDataUrl("png", 0x77, 4096));
        const avatarRes = await fetch(`${app.baseUrl}${avatarUrl}`);
        expect(avatarRes.status).toBe(200);
        expect(avatarRes.headers.get("content-type")).toBe("image/png");
        const avatarBuf = Buffer.from(await avatarRes.arrayBuffer());
        expect(avatarBuf.length).toBe(4096);
      } finally {
        await app.close();
      }
    });
  });
});
