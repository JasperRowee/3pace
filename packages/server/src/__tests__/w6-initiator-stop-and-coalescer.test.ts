import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Bot, Message, WorkflowNetRun } from "@3pace/shared";
import { COALESCE_WINDOW_MS } from "../chat/result-coalescer.ts";
import {
  disposeBackgroundResultCoalescer,
  publishBackgroundTaskResult,
  setThreadActiveViewer,
} from "../chat/turn-queue.ts";
import { ThreePaceStore } from "../db.ts";
import { P2pSyncCoordinator } from "../p2p/sync.ts";
import {
  WORKFLOW_NET_RUNS_KV_KEY,
  cancelWorkflowNetRun,
  createWorkflowNet,
} from "../runtime/workflow-net.ts";

const tempDirs: string[] = [];

function makeStore(): ThreePaceStore {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "3pace-w6-t4-test-"));
  tempDirs.push(dir);
  return new ThreePaceStore(dir);
}

afterEach(() => {
  disposeBackgroundResultCoalescer();
  vi.useRealTimers();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // ignore temp cleanup errors
    }
  }
});

describe("Wave 6 Track 4 — P2P Initiator Remote-Bot Stop Permission", () => {
  const peerANodeId = "iroh://peer-a-initiator-001";
  const peerBNodeId = "iroh://peer-b-bystander-002";
  const friendAId = "friend_peer_a";
  const friendBId = "friend_peer_b";
  const groupId = "grp_shared_w6";
  const threadId = "thr_shared_w6";
  const localBotId = "bot_local_w6";

  function seedSharedGroupScenario(store: ThreePaceStore, triggerMessages: Message[]): void {
    store.mutate("seed_w6_shared_group", (snap) => {
      snap.me.remoteDebugAllowedFriendIds = [];
      snap.me.remoteDebugPolicies = {};
      snap.friends.push(
        {
          id: friendAId,
          name: "Peer A",
          irohNodeId: peerANodeId,
          status: "online",
          dmThreadId: "dm_peer_a",
          addedAt: Date.now(),
        },
        {
          id: friendBId,
          name: "Peer B",
          irohNodeId: peerBNodeId,
          status: "online",
          dmThreadId: "dm_peer_b",
          addedAt: Date.now(),
        },
      );
      snap.bots.push({
        id: localBotId,
        name: "LocalWorker",
        title: "Engineer",
        ownerId: snap.me.id,
        ownerName: snap.me.name,
        ownerDeviceName: snap.me.deviceName,
        engine: "codex",
        model: "gpt-5",
        systemPrompt: "",
        dmThreadId: "dm_bot_local_w6",
        busy: true,
        turnPhase: "thinking",
        activeThreadId: threadId,
        currentActivity: "Working on task",
      } as Bot);
      snap.groups.push({
        id: groupId,
        name: "Shared Team",
        threadId,
        memberBotIds: [localBotId],
        memberFriendIds: [friendAId, friendBId],
        createdAt: Date.now(),
      } as (typeof snap.groups)[number]);
      snap.threads.push({
        id: threadId,
        kind: "group",
        targetId: groupId,
        title: "Shared Team",
        unreadCount: 0,
        lastMessageAt: Date.now(),
        lastMessagePreview: "",
      } as (typeof snap.threads)[number]);
      snap.messagesByThread[threadId] = triggerMessages;
    });
  }

  it("allows Peer A who triggered local bot's active turn in a shared group to stop it without Remote Debug write permission", () => {
    const store = makeStore();
    const sync = new P2pSyncCoordinator(store);
    const now = Date.now();

    seedSharedGroupScenario(store, [
      {
        id: "msg_peer_a_trigger",
        threadId,
        role: "bot",
        senderFriendId: friendAId,
        senderUserId: friendAId,
        senderName: "Peer A",
        isRemoteFriend: true,
        kind: "text",
        text: "@LocalWorker please analyze the logs",
        createdAt: now - 1000,
      },
      {
        id: "msg_bot_streaming",
        threadId,
        role: "bot",
        senderBotId: localBotId,
        senderName: "LocalWorker",
        kind: "text",
        text: "",
        replyToId: "msg_peer_a_trigger",
        createdAt: now - 500,
        ...( { streaming: true } as Record<string, unknown> ),
      },
    ]);

    const res = sync.handleIncomingRemoteDebugStop(
      { botId: localBotId, botName: "LocalWorker" },
      peerANodeId,
    );

    expect(res.ok).toBe(true);
    expect(res.status).toBe(200);
    expect(res.stopped).toBe(true);
    expect(res.botId).toBe(localBotId);
    expect(res.botName).toBe("LocalWorker");
    expect(res.authorizedBy).toBe("initiator");

    const botAfter = store.getSnapshot().bots.find((b) => b.id === localBotId);
    expect(botAfter?.busy).toBe(false);
    expect(botAfter?.turnPhase).toBe("idle");
  });

  it("denies Peer B (403) who did NOT trigger the active turn when Remote Debug write is disabled", () => {
    const store = makeStore();
    const sync = new P2pSyncCoordinator(store);
    const now = Date.now();

    seedSharedGroupScenario(store, [
      {
        id: "msg_peer_a_trigger_2",
        threadId,
        role: "bot",
        senderFriendId: friendAId,
        senderUserId: friendAId,
        senderName: "Peer A",
        isRemoteFriend: true,
        kind: "text",
        text: "@LocalWorker run build",
        createdAt: now - 1000,
      },
      {
        id: "msg_bot_streaming_2",
        threadId,
        role: "bot",
        senderBotId: localBotId,
        senderName: "LocalWorker",
        kind: "text",
        text: "",
        replyToId: "msg_peer_a_trigger_2",
        createdAt: now - 500,
        ...( { streaming: true } as Record<string, unknown> ),
      },
    ]);

    const res = sync.handleIncomingRemoteDebugStop(
      { botId: localBotId, botName: "LocalWorker" },
      peerBNodeId,
    );

    expect(res.ok).toBe(false);
    expect(res.status).toBe(403);
    expect(res.code).toBe("REMOTE_DEBUG_NOT_ALLOWED");

    const botAfter = store.getSnapshot().bots.find((b) => b.id === localBotId);
    expect(botAfter?.busy).toBe(true);
  });

  it("denies Peer A (403) from stopping a turn triggered by the local owner", () => {
    const store = makeStore();
    const sync = new P2pSyncCoordinator(store);
    const now = Date.now();
    const myId = store.getSnapshot().me.id;

    seedSharedGroupScenario(store, [
      {
        id: "msg_owner_trigger",
        threadId,
        role: "user",
        senderUserId: myId,
        senderName: "Owner",
        kind: "text",
        text: "@LocalWorker deploy release",
        createdAt: now - 1000,
      },
      {
        id: "msg_bot_streaming_owner",
        threadId,
        role: "bot",
        senderBotId: localBotId,
        senderName: "LocalWorker",
        kind: "text",
        text: "",
        replyToId: "msg_owner_trigger",
        triggeredByUserId: myId,
        createdAt: now - 500,
        ...( { streaming: true } as Record<string, unknown> ),
      },
    ]);

    const res = sync.handleIncomingRemoteDebugStop(
      { botId: localBotId, botName: "LocalWorker" },
      peerANodeId,
    );

    expect(res.ok).toBe(false);
    expect(res.status).toBe(403);
    expect(res.code).toBe("REMOTE_DEBUG_NOT_ALLOWED");

    const botAfter = store.getSnapshot().bots.find((b) => b.id === localBotId);
    expect(botAfter?.busy).toBe(true);
  });

  it("cancelling a workflow run fires best-effort stopRemoteBotTurn for woken remote peer bots", async () => {
    const store = makeStore();
    const sync = new P2pSyncCoordinator(store);
    const stopSpy = vi
      .spyOn(sync, "stopRemoteBotTurn")
      .mockResolvedValue({ ok: true, status: 200, stopped: true });

    const remoteBotId = "bot_remote_peer_wf_1";
    const wfThreadId = "thr_wf_remote_1";
    const now = Date.now();

    store.mutate("seed_remote_bot_for_wf", (snap) => {
      snap.bots.push({
        id: remoteBotId,
        name: "PeerCoder",
        title: "Remote Engineer",
        ownerId: friendAId,
        ownerName: "Peer A",
        ownerDeviceName: "Peer Mac",
        ownerNodeId: peerANodeId,
        isRemoteFriendBot: true,
        engine: "codex",
        model: "gpt-5",
        systemPrompt: "",
        dmThreadId: "dm_remote_bot_wf_1",
        busy: true,
        turnPhase: "thinking",
        activeThreadId: wfThreadId,
      } as Bot);
      snap.threads.push({
        id: wfThreadId,
        kind: "group",
        targetId: "grp_wf_1",
        title: "WF Group",
        unreadCount: 0,
        lastMessageAt: now,
        lastMessagePreview: "",
      } as (typeof snap.threads)[number]);
    });

    const createdNet = createWorkflowNet(store, {
      name: "Remote Bot WF",
      description: "Test remote stop on cancel",
      kind: "run",
      enabled: true,
      threadId: wfThreadId,
      projectId: null,
      createdBy: "user",
      nodes: [
        { id: "n_trigger", type: "trigger", label: "Start", x: 0, y: 0, config: { triggerKind: "manual" } },
        {
          id: "n_remote",
          type: "agent",
          label: "Remote Step",
          x: 200,
          y: 0,
          config: { botId: remoteBotId, botName: "PeerCoder", instruction: "Do remote work" },
        },
      ],
      edges: [{ id: "e1", from: "n_trigger", to: "n_remote" }],
    });

    expect(createdNet.ok).toBe(true);
    const netDef = createdNet.net!;

    const run: WorkflowNetRun = {
      id: "wfrun_remote_cancel_1",
      netId: netDef.id,
      netName: netDef.name,
      threadId: wfThreadId,
      kind: "run",
      status: "running",
      currentNodeId: "n_remote",
      nodeStates: {
        n_trigger: { status: "done", startedAt: now - 2000, finishedAt: now - 1900 },
        n_remote: { status: "running", startedAt: now - 1800 },
      },
      startedAt: now - 2000,
      updatedAt: now - 1800,
    };
    store.setKv(WORKFLOW_NET_RUNS_KV_KEY, [run]);

    const cancelRes = cancelWorkflowNetRun(store, run.id);
    expect(cancelRes.ok).toBe(true);
    expect(cancelRes.run?.status).toBe("cancelled");
    expect(cancelRes.remoteStoppedBotIds).toContain(remoteBotId);
    expect(stopSpy).toHaveBeenCalledTimes(1);
    expect(stopSpy).toHaveBeenCalledWith(remoteBotId);
  });
});

describe("Wave 6 Track 4 — 60s ResultCoalescer Production Wiring", () => {
  const threadId = "thr_bg_coalesce_1";
  const botId = "bot_bg_worker_1";

  function seedThreadAndBot(store: ThreePaceStore): void {
    store.mutate("seed_bg_thread_bot", (snap) => {
      snap.bots.push({
        id: botId,
        name: "BgWorker",
        title: "Worker",
        ownerId: snap.me.id,
        ownerName: snap.me.name,
        ownerDeviceName: snap.me.deviceName,
        engine: "codex",
        model: "gpt-5",
        systemPrompt: "",
        dmThreadId: "dm_bg_worker_1",
        busy: false,
        turnPhase: "idle",
      } as Bot);
      snap.threads.push({
        id: threadId,
        kind: "bot_dm",
        targetId: botId,
        title: "BgWorker",
        unreadCount: 0,
        lastMessageAt: Date.now(),
        lastMessagePreview: "",
      } as (typeof snap.threads)[number]);
      snap.messagesByThread[threadId] = [];
    });
  }

  it("delivers urgent/failed results immediately even when user is away", () => {
    vi.useFakeTimers();
    const store = makeStore();
    seedThreadAndBot(store);
    setThreadActiveViewer(threadId, false);

    const emittedBatches: Array<{ reason: string; count: number; text: string }> = [];
    const status = publishBackgroundTaskResult({
      store,
      threadId,
      botId,
      dedupeKey: "task_fail_1",
      phase: "failed",
      summary: "Build failed with exit code 1",
      onEmit: (_tid, batch, meta, msg) => {
        emittedBatches.push({ reason: meta.reason, count: batch.length, text: msg.text });
      },
    });

    expect(status).toBe("emitted_now");
    expect(emittedBatches).toHaveLength(1);
    expect(emittedBatches[0]).toEqual({
      reason: "urgent",
      count: 1,
      text: "Build failed with exit code 1",
    });

    const msgs = store.getSnapshot().messagesByThread[threadId] ?? [];
    expect(msgs).toHaveLength(1);
    expect(msgs[0]!.text).toBe("Build failed with exit code 1");
  });

  it("coalesces multiple normal completions while away into 1 merged delivery after 60s with latest-wins dedupe", () => {
    vi.useFakeTimers();
    const store = makeStore();
    seedThreadAndBot(store);
    setThreadActiveViewer(threadId, false);

    const emittedBatches: Array<{ reason: string; count: number; text: string }> = [];
    const onEmit = (_tid: string, batch: Array<{ summary: string }>, meta: { reason: string }, msg: Message) => {
      emittedBatches.push({ reason: meta.reason, count: batch.length, text: msg.text });
    };

    const s1 = publishBackgroundTaskResult({
      store,
      threadId,
      botId,
      dedupeKey: "task_a",
      summary: "Task A draft ready",
      createdAt: 1_000,
      onEmit,
    });
    const s2 = publishBackgroundTaskResult({
      store,
      threadId,
      botId,
      dedupeKey: "task_a",
      summary: "Task A finalized",
      createdAt: 2_000,
      onEmit,
    });
    const s3 = publishBackgroundTaskResult({
      store,
      threadId,
      botId,
      dedupeKey: "task_b",
      summary: "Task B completed",
      createdAt: 3_000,
      onEmit,
    });

    expect(s1).toBe("buffered");
    expect(s2).toBe("buffered");
    expect(s3).toBe("buffered");
    expect(emittedBatches).toHaveLength(0);
    expect(store.getSnapshot().messagesByThread[threadId]).toHaveLength(0);

    // Just before 60s window expires -> still buffered
    vi.advanceTimersByTime(COALESCE_WINDOW_MS - 1);
    expect(emittedBatches).toHaveLength(0);

    // At 60s -> 1 merged delivery with 2 deduplicated items (Task A latest + Task B)
    vi.advanceTimersByTime(1);
    expect(emittedBatches).toHaveLength(1);
    expect(emittedBatches[0]!.reason).toBe("window_flush");
    expect(emittedBatches[0]!.count).toBe(2);
    expect(emittedBatches[0]!.text).toContain("Task A finalized");
    expect(emittedBatches[0]!.text).not.toContain("Task A draft ready");
    expect(emittedBatches[0]!.text).toContain("Task B completed");

    const msgs = store.getSnapshot().messagesByThread[threadId] ?? [];
    expect(msgs).toHaveLength(1);
  });

  it("delivers normal completions immediately when user is actively viewing the thread", () => {
    vi.useFakeTimers();
    const store = makeStore();
    seedThreadAndBot(store);
    setThreadActiveViewer(threadId, true);

    const emittedReasons: string[] = [];
    const status = publishBackgroundTaskResult({
      store,
      threadId,
      botId,
      dedupeKey: "task_live_1",
      summary: "Live task finished",
      onEmit: (_tid, _batch, meta) => {
        emittedReasons.push(meta.reason);
      },
    });

    expect(status).toBe("emitted_now");
    expect(emittedReasons).toEqual(["watching"]);
    expect(store.getSnapshot().messagesByThread[threadId]).toHaveLength(1);
  });
});
