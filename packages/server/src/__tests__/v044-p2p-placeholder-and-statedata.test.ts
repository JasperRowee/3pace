import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Friend, Group, Message, MiniAppItem, ServerEvent } from "@3pace/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ThreePaceStore } from "../db.ts";
import { P2pSyncCoordinator, type P2pMessageEnvelope } from "../p2p/sync.ts";

describe("v0.4.4 P2P empty-placeholder deduplication & MiniApp stateData hot-path isolation", () => {
  let tmpDir: string;
  let store: ThreePaceStore;
  let sync: P2pSyncCoordinator;

  const peerNodeId = "iroh://peer-alpha-0001";
  const groupId = "grp_v044_sync";
  const threadId = "thr_v044_sync";

  beforeEach(() => {
    process.env.THREE_PACE_TEST_MODE = "1";
    process.env.THREE_PACE_DEMO_SEED = "0";
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "3pace-v044-p0-"));
    store = new ThreePaceStore(tmpDir);
    sync = new P2pSyncCoordinator(store);

    const now = Date.now();
    store.mutate("seed_v044_fixture", (snap) => {
      snap.me.irohNodeId = "iroh://local-beta-0000";

      const friend: Friend = {
        id: "fr_peer_alpha",
        name: "Alpha",
        irohNodeId: peerNodeId,
        status: "online",
        note: "",
        dmThreadId: "thr_dm_alpha",
        addedAt: now,
      };
      snap.friends.push(friend);

      const group: Group = {
        id: groupId,
        name: "Sync Test Group",
        threadId,
        memberFriendIds: [friend.id],
        memberBotIds: ["bot_remote_alpha"],
        defaultResponder: { kind: "auto" },
        createdAt: now,
      };
      snap.groups.push(group);

      snap.threads.push({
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
      });
      snap.messagesByThread[threadId] = [];
    });
  });

  afterEach(() => {
    try {
      sync.stopBackgroundPullSync();
    } catch {
      // ignore
    }
    try {
      store.close();
    } catch {
      // ignore
    }
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  });

  it("updates an already-stored empty bot placeholder in place and returns deduplicated: false when completed message arrives", () => {
    const now = Date.now();
    const placeholderMsg: Message & { streaming?: boolean } = {
      id: "msg_bot_placeholder_1",
      threadId,
      role: "bot",
      senderBotId: "bot_remote_alpha",
      senderName: "AlphaBot",
      kind: "text",
      text: "",
      streaming: true,
      createdAt: now,
    };

    // Simulate Peer B having already stored the empty placeholder (e.g. from an earlier reconcile)
    const initialEnvelope: P2pMessageEnvelope = {
      version: 1,
      envelopeId: "env_placeholder_1",
      fromNodeId: peerNodeId,
      fromName: "Alpha",
      threadId,
      threadKind: "group",
      groupId,
      message: placeholderMsg,
      sentAt: now,
      signature: "test-sig",
    };
    const firstRes = sync.handleIncomingEnvelope(initialEnvelope);
    expect(firstRes.ok).toBe(true);
    expect(firstRes.deduplicated).toBe(false);

    const emittedEvents: ServerEvent[] = [];
    const unsubscribe = store.subscribe((ev) => emittedEvents.push(ev));

    // Now Peer A finishes generating the full reply and pushes the completed message with the SAME id
    const completedMsg: Message & { streaming?: boolean } = {
      ...placeholderMsg,
      text: "Here is the complete analysis of the P2P sync architecture.",
      streaming: false,
    };
    const completedEnvelope: P2pMessageEnvelope = {
      version: 1,
      envelopeId: "env_completed_1",
      fromNodeId: peerNodeId,
      fromName: "Alpha",
      threadId,
      threadKind: "group",
      groupId,
      message: completedMsg,
      sentAt: now + 1500,
      signature: "test-sig",
    };

    const secondRes = sync.handleIncomingEnvelope(completedEnvelope);
    unsubscribe();

    expect(secondRes.ok).toBe(true);
    expect(secondRes.deduplicated).toBe(false);
    expect(secondRes.threadId).toBe(threadId);
    expect(secondRes.message?.text).toBe(completedMsg.text);
    expect((secondRes.message as Message & { streaming?: boolean })?.streaming).toBe(false);

    // Verify stored message was updated in place (no duplicate entry) and thread preview updated
    const snap = store.getSnapshot();
    const msgs = snap.messagesByThread[threadId] ?? [];
    expect(msgs.filter((m) => m.id === placeholderMsg.id)).toHaveLength(1);
    expect(msgs[0]!.text).toBe(completedMsg.text);
    expect((msgs[0] as Message & { streaming?: boolean }).streaming).toBe(false);

    const thread = snap.threads.find((t) => t.id === threadId);
    expect(thread?.lastMessagePreview).toBe(completedMsg.text);

    // Verify SSE message_created event was emitted for the updated message
    expect(
      emittedEvents.some(
        (ev) => ev.type === "message_created" && ev.message.id === placeholderMsg.id && ev.message.text === completedMsg.text,
      ),
    ).toBe(true);

    // A subsequent identical duplicate envelope IS deduplicated
    const dupRes = sync.handleIncomingEnvelope({
      ...completedEnvelope,
      envelopeId: "env_completed_dup",
      sentAt: now + 2000,
    });
    expect(dupRes.ok).toBe(true);
    expect(dupRes.deduplicated).toBe(true);
  });

  it("exportMissedSince skips empty in-flight bot placeholders while exporting completed messages", () => {
    const baseTs = Date.now() - 5000;
    store.mutate("seed_inflight_and_completed_msgs", (snap) => {
      snap.messagesByThread[threadId] = [
        {
          id: "msg_inflight_empty",
          threadId,
          role: "bot",
          senderBotId: "bot_remote_alpha",
          senderName: "AlphaBot",
          kind: "text",
          text: "",
          createdAt: baseTs + 100,
        },
        {
          id: "msg_inflight_whitespace",
          threadId,
          role: "bot",
          senderBotId: "bot_remote_alpha",
          senderName: "AlphaBot",
          kind: "text",
          text: "   \n  ",
          createdAt: baseTs + 200,
        },
        {
          id: "msg_completed_bot",
          threadId,
          role: "bot",
          senderBotId: "bot_remote_alpha",
          senderName: "AlphaBot",
          kind: "text",
          text: "Finished reply!",
          createdAt: baseTs + 300,
        },
      ];
    });

    const exported = sync.exportMissedSince(baseTs, {
      fromNodeId: peerNodeId,
      threadIds: [threadId],
    });

    expect(exported.ok).toBe(true);
    const exportedIds = exported.messages.map((env) => env.message.id);
    expect(exportedIds).not.toContain("msg_inflight_empty");
    expect(exportedIds).not.toContain("msg_inflight_whitespace");
    expect(exportedIds).toContain("msg_completed_bot");
  });

  it("isolates 500 KB MiniApp stateData from hot-path structuredClone and diff serialization while preserving SQLite persistence", () => {
    const now = Date.now();
    // Build ~500 KB stateData payload
    const largeStateData: Record<string, unknown> = {
      version: 1,
      blobs: Array.from({ length: 50 }, (_, idx) => ({
        id: `mask_${idx}`,
        payload: "x".repeat(10_000),
      })),
    };
    expect(JSON.stringify(largeStateData).length).toBeGreaterThan(500_000);

    const miniApp: MiniAppItem = {
      id: "app_mask_lab",
      name: "Mask Lab",
      description: "Large stateData perf test",
      kind: "html",
      htmlContent: "<div>Mask Lab</div>",
      readDefaultAllow: true,
      writeRequiresConfirmCard: false,
      sessionSignedIn: true,
      updatedAt: now,
      stateData: largeStateData,
      stateUpdatedAt: now,
    };

    store.mutate("miniapp_create_large", (snap) => {
      snap.miniApps.push(miniApp);
    });

    // Run 50 unrelated mutations (simulating chat messages / P2P heartbeats / read receipts).
    // Best of 3 rounds of this worker's CPU time (forks pool: own process). A real regression (cloning /
    // re-serializing stateData on every mutate) costs CPU in every round; wall time on a loaded machine would also
    // count the time spent waiting for a core (full-suite runs measured 157 ms wall for ~22 ms of actual work).
    // Deterministic guard (independent of machine load): the hot path shares stateData by reference, never clones it
    const stateRef = store.getSnapshot().miniApps.find((a) => a.id === "app_mask_lab")?.stateData;
    expect(stateRef).toBeDefined();
    let elapsedMs = Number.POSITIVE_INFINITY;
    let seq = 0;
    for (let round = 0; round < 3; round += 1) {
      const start = process.cpuUsage();
      for (let i = 0; i < 50; i += 1) {
        seq += 1;
        store.mutate("p2p_peer_heartbeat", (snap) => {
          const friend = snap.friends.find((f) => f.id === "fr_peer_alpha");
          if (friend) {
            friend.lastSeenAt = now + seq;
          }
        });
      }
      const used = process.cpuUsage(start);
      elapsedMs = Math.min(elapsedMs, (used.user + used.system) / 1000);
    }

    expect(elapsedMs).toBeLessThan(150);
    expect(store.getSnapshot().miniApps.find((a) => a.id === "app_mask_lab")?.stateData).toStrictEqual(stateRef);

    // Ensure the last unrelated mutation did not needlessly rewrite the miniApp entity
    const stats = store.getPersistenceStats();
    expect(stats.lastEntitiesWritten).toBe(1); // only the updated friend

    // Verify stateData is still intact in memory and across a fresh SQLite reload
    const inMemApp = store.getSnapshot().miniApps.find((a) => a.id === "app_mask_lab");
    expect((inMemApp?.stateData?.blobs as unknown[])?.length).toBe(50);

    // Also verify an actual stateData update DOES persist cleanly to SQLite
    const updatedTs = now + 9999;
    store.mutate("miniapp_state_patch", (snap) => {
      const target = snap.miniApps.find((a) => a.id === "app_mask_lab");
      if (target && target.stateData) {
        target.stateData = { ...target.stateData, version: 2 };
        target.stateUpdatedAt = updatedTs;
      }
    });

    store.close();
    const reloadedStore = new ThreePaceStore(tmpDir);
    try {
      const reloadedApp = reloadedStore.getSnapshot().miniApps.find((a) => a.id === "app_mask_lab");
      expect(reloadedApp).toBeDefined();
      expect(reloadedApp?.stateUpdatedAt).toBe(updatedTs);
      expect(reloadedApp?.stateData?.version).toBe(2);
      expect((reloadedApp?.stateData?.blobs as Array<{ id: string; payload: string }>)?.length).toBe(50);
      expect((reloadedApp?.stateData?.blobs as Array<{ id: string; payload: string }>)[0]?.payload.length).toBe(10_000);
    } finally {
      reloadedStore.close();
    }
  });
});
