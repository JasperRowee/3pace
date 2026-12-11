import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Bot, ThreadSummary } from "@3pace/shared";
import { ThreePaceStore } from "../db.ts";
import {
  clearBotTurnQueue,
  enqueueBotTurn,
  getBotMaxConcurrency,
  postThreadMessage,
} from "../chat-engine.ts";
import { reconcileGhostBusyBots, stopAllAiRuns } from "../ai/runner.ts";
import { P2pSyncCoordinator } from "../p2p/sync.ts";

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "3pace-perf-conc-"));
  tempDirs.push(dir);
  return dir;
}

function makeBot(id: string, name: string): Bot {
  return {
    id,
    name,
    title: "Specialist Engineer",
    ownerId: "me",
    ownerName: "Owner",
    ownerDeviceName: "Mac",
    engine: "claude",
    model: "claude-sonnet-4-6",
    memoryGeneral: "",
    memoryOwnerPrivate: "",
    systemPrompt: `You are ${name}.`,
    callPolicy: {
      allowedCallers: ["*"],
      allowChatAndRead: true,
      allowDocAndSheetWrite: true,
      allowShellExecution: true,
      allowMiniAppWrite: true,
      allowBrowserControl: false,
      allowOsControl: false,
      exposeOwnerPrivateMemoryInGroups: false,
    },
    skillIds: [],
    busy: false,
    currentActivity: null,
    dmThreadId: `th_dm_${id}`,
    createdAt: 1700000000000,
  };
}

function seedAssistantAndSpecialist(store: ThreePaceStore) {
  const assistant = makeBot("bot_primary_assistant", "PrimaryAssistant");
  const specialist = makeBot("bot_specialist_worker", "SpecialistWorker");
  store.mutate("seed_test_bots", (snap) => {
    snap.me.assistantBotId = assistant.id;
    snap.bots.push(assistant, specialist);
    const makeDm = (bot: Bot): ThreadSummary => ({
      id: bot.dmThreadId,
      kind: "bot_dm",
      targetId: bot.id,
      title: bot.name,
      subtitle: bot.title,
      unreadCount: 0,
      pinned: false,
      hidden: false,
      lastMessagePreview: "",
      lastMessageAt: 1700000000000,
    });
    snap.threads.push(makeDm(assistant), makeDm(specialist));
    snap.messagesByThread[assistant.dmThreadId] = [];
    snap.messagesByThread[specialist.dmThreadId] = [];
  });
  return { assistant, specialist };
}

async function waitFor(predicate: () => boolean, timeoutMs = 2500): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, 15));
  }
  throw new Error(`waitFor timed out after ${timeoutMs}ms`);
}

afterEach(() => {
  stopAllAiRuns();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // ignore cleanup errors
    }
  }
});

describe("Server perf, specialist concurrency default, Case A removal & ghost-busy recovery", () => {
  it("1. defaults specialist bot concurrency to 3 while keeping primary assistant unlimited and honoring explicit maxConcurrency", () => {
    const store = new ThreePaceStore(makeTempDir());
    try {
      const { assistant, specialist } = seedAssistantAndSpecialist(store);
      const assistantId = assistant.id;

      expect(getBotMaxConcurrency(store, assistantId)).toBe(Number.POSITIVE_INFINITY);
      expect(getBotMaxConcurrency(store, specialist.id)).toBe(3);

      store.patchBotEntityFast(specialist.id, (b) => {
        b.maxConcurrency = 1;
      });
      expect(getBotMaxConcurrency(store, specialist.id)).toBe(1);

      store.patchBotEntityFast(specialist.id, (b) => {
        b.maxConcurrency = 5;
      });
      expect(getBotMaxConcurrency(store, specialist.id)).toBe(5);
    } finally {
      store.close();
    }
  });

  it("2. does NOT spawn a legacy Case A front-desk ack reply when specialist bot is busy in the same thread", async () => {
    const store = new ThreePaceStore(makeTempDir());
    try {
      const { assistant, specialist } = seedAssistantAndSpecialist(store);
      const assistantId = assistant.id;
      // Force maxConcurrency = 1 so the 2nd message in the same thread queues instead of running concurrently
      store.patchBotEntityFast(specialist.id, (b) => {
        b.maxConcurrency = 1;
      });

      const dmThreadId = specialist.dmThreadId;
      const roles: string[] = [];
      let releaseFirst!: () => void;
      const firstPromise = new Promise<void>((resolve) => {
        releaseFirst = resolve;
      });

      const customRunner = async (ctx: { sessionRole?: "worker" | "front" }) => {
        const role = ctx.sessionRole ?? "worker";
        roles.push(role);
        if (roles.length === 1) {
          await firstPromise;
          return "First worker reply";
        }
        return "Second queued worker reply";
      };

      postThreadMessage(store, dmThreadId, { text: "First task" }, { customRunner });
      await waitFor(() => roles.length === 1);

      const secondRes = postThreadMessage(
        store,
        dmThreadId,
        { text: "Follow-up in same thread" },
        { customRunner },
      );
      expect(secondRes.ok).toBe(true);
      // Give event loop a moment to ensure no legacy front-desk session fires
      await new Promise((r) => setTimeout(r, 120));
      expect(roles).toEqual(["worker"]);

      releaseFirst();
      await waitFor(() => roles.length === 2);
      expect(roles).toEqual(["worker", "worker"]);
      clearBotTurnQueue(store, { botId: specialist.id });
    } finally {
      store.close();
    }
  });

  it("3. heals ghost-busy accepted/pid:null bot state on enqueue, reconciler sweep, and server reboot without full snapshot cloning", async () => {
    const dir = makeTempDir();
    const store = new ThreePaceStore(dir);
    try {
      const { assistant, specialist } = seedAssistantAndSpecialist(store);
      const assistantId = assistant.id;

      // Simulate a dead turn stuck in busy: true + turnPhase: "accepted" with no active runner
      store.patchBotEntityFast(specialist.id, (b) => {
        b.maxConcurrency = 1;
        b.busy = true;
        b.turnPhase = "accepted";
        b.activeThreadId = specialist.dmThreadId;
      });

      // Enqueueing a new turn must NOT deadlock behind the ghost accepted state
      let ran = false;
      const enq = enqueueBotTurn(store, specialist.id, specialist.dmThreadId, async () => {
        ran = true;
      });
      expect(enq.queued).toBe(false);
      await waitFor(() => ran);
      expect(store.getSnapshotReadOnly().bots.find((b) => b.id === specialist.id)?.busy).toBe(false);
      expect(store.getSnapshotReadOnly().bots.find((b) => b.id === specialist.id)?.turnPhase).toBe("idle");

      // Re-inject ghost accepted state and verify sweepStaleRemoteBots heals it with ZERO getSnapshot() clones
      store.patchBotEntityFast(specialist.id, (b) => {
        b.busy = true;
        b.turnPhase = "accepted";
      });
      const p2pSync = new P2pSyncCoordinator(store);
      const getSnapshotSpy = vi.spyOn(store, "getSnapshot");
      const now = Date.now();
      p2pSync.sweepStaleRemoteBots(now);
      p2pSync.sweepStaleRemoteBots(now + 10_000);
      expect(getSnapshotSpy).not.toHaveBeenCalled();
      getSnapshotSpy.mockRestore();

      expect(store.getSnapshotReadOnly().bots.find((b) => b.id === specialist.id)?.busy).toBe(false);
      expect(store.getSnapshotReadOnly().bots.find((b) => b.id === specialist.id)?.turnPhase).toBe("idle");

      // Also verify waiting_approval is preserved by reconcileGhostBusyBots
      store.patchBotEntityFast(specialist.id, (b) => {
        b.busy = false;
        b.turnPhase = "waiting_approval";
      });
      expect(reconcileGhostBusyBots(store, { nowMs: now + 60_000 })).toEqual([]);
      expect(store.getSnapshotReadOnly().bots.find((b) => b.id === specialist.id)?.turnPhase).toBe("waiting_approval");

      // Re-inject ghost accepted state, close store, and reopen to verify boot-time recovery
      store.patchBotEntityFast(specialist.id, (b) => {
        b.busy = true;
        b.turnPhase = "accepted";
      });
    } finally {
      store.close();
    }

    const reopened = new ThreePaceStore(dir);
    try {
      const bots = reopened.getSnapshotReadOnly().bots;
      for (const b of bots) {
        if (b.isRemoteFriendBot) continue;
        expect(b.busy).toBe(false);
        expect(b.turnPhase).not.toBe("accepted");
      }
    } finally {
      reopened.close();
    }
  });

  it("4. protects locally-owned bot avatars from being overwritten by stale incoming P2P botProfile sync", () => {
    const store = new ThreePaceStore(makeTempDir());
    try {
      const { assistant } = seedAssistantAndSpecialist(store);
      store.patchBotEntityFast(assistant.id, (b) => {
        b.avatarShape = "clover";
        b.avatarColor = "coral";
        b.avatarUrl = "https://local.example/custom-avatar.png";
        b.avatarCrop = "circle";
        b.mascotExpression = "happy";
      });

      const p2pSync = new P2pSyncCoordinator(store);
      const staleProfile = {
        id: assistant.id,
        name: "StaleRemoteName",
        title: "Stale Title",
        engine: "codex" as const,
        model: "gpt-5.4",
        ownerNodeId: "peer_node_stale_123",
        ownerName: "RemotePeer",
        avatarShape: "squircle",
        avatarColor: "teal",
        avatarUrl: "https://stale.example/old-avatar.png",
        mascotExpression: "idle" as const,
      };

      // 1) mergeRemoteBotProfileIntoSnapshot (used by reconcile / group sync / incoming envelope)
      const changed = store.mutate("test_stale_p2p_bot_profile_merge", (draft) => {
        return (
          p2pSync as unknown as {
            mergeRemoteBotProfileIntoSnapshot: (
              snap: typeof draft,
              profile: typeof staleProfile,
              ownerNodeId?: string | null,
              ownerName?: string,
            ) => boolean;
          }
        ).mergeRemoteBotProfileIntoSnapshot(draft, staleProfile, "peer_node_stale_123", "RemotePeer");
      });
      expect(changed).toBe(false);

      const afterMerge = store.getSnapshotReadOnly().bots.find((b) => b.id === assistant.id)!;
      expect(afterMerge.avatarShape).toBe("clover");
      expect(afterMerge.avatarColor).toBe("coral");
      expect(afterMerge.avatarUrl).toBe("https://local.example/custom-avatar.png");
      expect(afterMerge.avatarCrop).toBe("circle");
      expect(afterMerge.mascotExpression).toBe("happy");

      // 2) handleIncomingBotProfileUpdate must also refuse overwriting a local bot
      const updateRes = p2pSync.handleIncomingBotProfileUpdate({
        fromNodeId: "peer_node_stale_123",
        botProfile: staleProfile,
      });
      expect(updateRes.ok).toBe(true);
      expect(updateRes.updated).toBe(false);

      const afterUpdate = store.getSnapshotReadOnly().bots.find((b) => b.id === assistant.id)!;
      expect(afterUpdate.avatarShape).toBe("clover");
      expect(afterUpdate.avatarColor).toBe("coral");
      expect(afterUpdate.avatarUrl).toBe("https://local.example/custom-avatar.png");
      expect(afterUpdate.avatarCrop).toBe("circle");
      expect(afterUpdate.mascotExpression).toBe("happy");
    } finally {
      store.close();
    }
  });
});
