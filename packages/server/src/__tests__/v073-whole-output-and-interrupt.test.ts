import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Bot, LiveTaskCardPayload, Message } from "@3pace/shared";
import { afterEach, describe, expect, it } from "vitest";
import { settleLinkedLiveTaskCardMessagesInDraft } from "../ai/runner.ts";
import { cleanupHistoricalMessagesOnBoot, ThreePaceStore } from "../db.ts";
import { P2pSyncCoordinator } from "../p2p/sync.ts";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function ensureLocalBot(store: ThreePaceStore): Bot {
  const existing = store.getSnapshot().bots[0];
  if (existing) return existing;
  const bot: Bot = {
    id: "bot_v073_local",
    name: "Luna",
    title: "Engineer",
    ownerId: "user_me",
    ownerName: "Owner",
    ownerDeviceName: "Mac",
    dmThreadId: "dm_bot_v073_local",
    engine: "claude",
    model: "claude-sonnet-4-6",
    memoryGeneral: "",
    memoryOwnerPrivate: "",
    systemPrompt: "Test bot",
    callPolicy: {
      allowedCallers: ["*"],
      allowChatAndRead: true,
      allowDocAndSheetWrite: true,
      allowShellExecution: true,
      allowMiniAppWrite: true,
      allowBrowserControl: true,
      exposeOwnerPrivateMemoryInGroups: false,
    },
    skillIds: [],
    busy: false,
    createdAt: Date.now(),
  };
  store.mutate("seed_v073_local_bot", (draft) => {
    draft.bots.push(bot);
  });
  return bot;
}

function makeSteps(doneCount: number, runningCount: number, pendingCount: number) {
  const steps: NonNullable<LiveTaskCardPayload["steps"]> = [];
  let idx = 1;
  for (let i = 0; i < doneCount; i += 1) {
    steps.push({ id: `s${idx}`, title: `Step ${idx}`, status: "done" });
    idx += 1;
  }
  for (let i = 0; i < runningCount; i += 1) {
    steps.push({ id: `s${idx}`, title: `Step ${idx}`, status: "running" });
    idx += 1;
  }
  for (let i = 0; i < pendingCount; i += 1) {
    steps.push({ id: `s${idx}`, title: `Step ${idx}`, status: "pending" });
    idx += 1;
  }
  return steps;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  }
});

describe("v073 server state-integrity fixes", () => {
  it("cleanupHistoricalMessagesOnBoot marks a running card with 3/6 done steps as cancelled (3 done + 3 pending, NOT completed)", () => {
    const store = new ThreePaceStore(makeTempDir("3pace-v073-boot-unfinished-"));
    const bot = ensureLocalBot(store);
    const snap = store.getSnapshot();
    const threadId = `dm_${bot.id}`;
    const startedAt = Date.now() - 120_000;
    const updatedAt = startedAt + 45_000;

    const unfinishedMsg = {
      id: "msg_unfinished_3_of_6",
      threadId,
      role: "bot" as const,
      kind: "text" as const,
      senderBotId: bot.id,
      senderName: bot.name,
      text: "已完成前三个步骤，正在处理第四步...",
      createdAt: startedAt,
      streaming: false,
      liveTaskCard: {
        taskLineId: "tl_unfinished_1",
        mode: "solo" as const,
        specEnabled: false,
        approvalRequired: false,
        phase: "running" as const,
        leadBotId: bot.id,
        title: "Refactor 6 modules",
        startedAt,
        updatedAt,
        steps: makeSteps(3, 1, 2),
        workers: [],
      },
    };

    const titleOnlyMsg = {
      id: "msg_done_steps_no_body",
      threadId,
      role: "bot" as const,
      kind: "task_card" as const,
      senderBotId: bot.id,
      senderName: bot.name,
      text: "Refactor 6 modules",
      createdAt: startedAt,
      streaming: false,
      liveTaskCard: {
        taskLineId: "tl_no_body_1",
        mode: "solo" as const,
        specEnabled: false,
        approvalRequired: false,
        phase: "running" as const,
        leadBotId: bot.id,
        title: "Refactor 6 modules",
        startedAt,
        updatedAt,
        steps: makeSteps(6, 0, 0),
        workers: [],
      },
    };

    snap.messagesByThread[threadId] = [
      unfinishedMsg as unknown as Message,
      titleOnlyMsg as unknown as Message,
    ];

    expect(cleanupHistoricalMessagesOnBoot(snap)).toBe(true);

    // 3/6 unfinished card -> cancelled, 3 done + 3 pending (running reverted to pending)
    expect(unfinishedMsg.liveTaskCard.phase).toBe("cancelled");
    expect(unfinishedMsg.liveTaskCard.updatedAt).toBe(updatedAt);
    expect(unfinishedMsg.liveTaskCard.steps.map((s) => s.status)).toEqual([
      "done",
      "done",
      "done",
      "pending",
      "pending",
      "pending",
    ]);

    // 6/6 done steps but text === title (missing real final output) -> cancelled
    expect(titleOnlyMsg.liveTaskCard.phase).toBe("cancelled");
    expect(titleOnlyMsg.liveTaskCard.updatedAt).toBe(updatedAt);
  });

  it("cleanupHistoricalMessagesOnBoot marks a running card with 6/6 done steps AND final body text as completed", () => {
    const store = new ThreePaceStore(makeTempDir("3pace-v073-boot-complete-"));
    const bot = ensureLocalBot(store);
    const snap = store.getSnapshot();
    const threadId = `dm_${bot.id}`;
    const startedAt = Date.now() - 120_000;
    const updatedAt = startedAt + 60_000;

    const completedMsg = {
      id: "msg_complete_6_of_6",
      threadId,
      role: "bot" as const,
      kind: "text" as const,
      senderBotId: bot.id,
      senderName: bot.name,
      text: "6 个模块已全部重构完成并通过了 typecheck 与单元测试。",
      createdAt: startedAt,
      streaming: false,
      liveTaskCard: {
        taskLineId: "tl_complete_1",
        mode: "solo" as const,
        specEnabled: false,
        approvalRequired: false,
        phase: "running" as const,
        leadBotId: bot.id,
        title: "Refactor 6 modules",
        startedAt,
        updatedAt,
        steps: makeSteps(6, 0, 0),
        workers: [],
      },
    };

    snap.messagesByThread[threadId] = [completedMsg as unknown as Message];

    expect(cleanupHistoricalMessagesOnBoot(snap)).toBe(true);
    expect(completedMsg.liveTaskCard.phase).toBe("completed");
    expect(completedMsg.liveTaskCard.steps.every((s) => s.status === "done")).toBe(true);
  });

  it("idle local-bot sweep settles unfinished 3/6 card as cancelled and 6/6 with final text as completed", () => {
    const store = new ThreePaceStore(makeTempDir("3pace-v073-idle-sweep-"));
    const bot = ensureLocalBot(store);
    const p2p = new P2pSyncCoordinator(store);
    const threadId = `dm_${bot.id}`;
    const startedAt = Date.now() - 180_000;
    const updatedAt = startedAt + 30_000;

    store.mutate("seed_idle_sweep_cards", (draft) => {
      const b = draft.bots.find((item) => item.id === bot.id);
      if (b) b.busy = false;
      draft.messagesByThread[threadId] = [
        {
          id: "msg_idle_unfinished",
          threadId,
          role: "bot",
          kind: "text",
          senderBotId: bot.id,
          senderName: bot.name,
          text: "正在执行第 4 步...",
          createdAt: startedAt,
          streaming: false,
          liveTaskCard: {
            taskLineId: "tl_idle_unfinished",
            mode: "solo",
            specEnabled: false,
            approvalRequired: false,
            phase: "running",
            leadBotId: bot.id,
            title: "Build release",
            startedAt,
            updatedAt,
            steps: makeSteps(3, 1, 2),
            workers: [],
          },
        } as unknown as Message,
        {
          id: "msg_idle_complete",
          threadId,
          role: "bot",
          kind: "text",
          senderBotId: bot.id,
          senderName: bot.name,
          text: "发布包构建完成，产物位于 dist/release.tar.gz。",
          createdAt: startedAt + 5_000,
          streaming: false,
          liveTaskCard: {
            taskLineId: "tl_idle_complete",
            mode: "solo",
            specEnabled: false,
            approvalRequired: false,
            phase: "running",
            leadBotId: bot.id,
            title: "Build release",
            startedAt: startedAt + 5_000,
            updatedAt: updatedAt + 5_000,
            steps: makeSteps(6, 0, 0),
            workers: [],
          },
        } as unknown as Message,
      ];
    });

    p2p.sweepStaleRemoteBots(Date.now());

    const msgs = store.getSnapshot().messagesByThread[threadId] ?? [];
    const unfinished = msgs.find((m) => m.id === "msg_idle_unfinished");
    const complete = msgs.find((m) => m.id === "msg_idle_complete");

    expect(unfinished?.liveTaskCard?.phase).toBe("cancelled");
    expect(unfinished?.liveTaskCard?.updatedAt).toBe(updatedAt);
    expect(unfinished?.liveTaskCard?.steps?.map((s) => s.status)).toEqual([
      "done",
      "done",
      "done",
      "pending",
      "pending",
      "pending",
    ]);

    expect(complete?.liveTaskCard?.phase).toBe("completed");
    expect(complete?.liveTaskCard?.steps?.every((s) => s.status === "done")).toBe(true);
  });

  it("settleLinkedLiveTaskCardMessagesInDraft settles all other running messages linked to the same taskLineId", () => {
    const store = new ThreePaceStore(makeTempDir("3pace-v073-linked-cards-"));
    const bot = ensureLocalBot(store);
    const snap = store.getSnapshot();
    const threadId = `dm_${bot.id}`;
    const now = Date.now();
    const emittedIds: string[] = [];

    const dupCardMsg = {
      id: "msg_linked_running_1",
      threadId,
      role: "bot" as const,
      kind: "task_card" as const,
      senderBotId: bot.id,
      senderName: bot.name,
      text: "Weekly report",
      createdAt: now - 60_000,
      streaming: true,
      liveTaskCard: {
        taskLineId: "tl_shared_1",
        mode: "solo" as const,
        specEnabled: false,
        approvalRequired: false,
        phase: "running" as const,
        leadBotId: bot.id,
        title: "Weekly report",
        startedAt: now - 60_000,
        updatedAt: now - 5_000,
        steps: makeSteps(5, 1, 0),
        workers: [],
      },
    };

    const unrelatedRunningMsg = {
      id: "msg_other_tl_running",
      threadId,
      role: "bot" as const,
      kind: "task_card" as const,
      senderBotId: bot.id,
      senderName: bot.name,
      text: "Other task",
      createdAt: now - 10_000,
      streaming: true,
      liveTaskCard: {
        taskLineId: "tl_other_2",
        mode: "solo" as const,
        specEnabled: false,
        approvalRequired: false,
        phase: "running" as const,
        leadBotId: bot.id,
        title: "Other task",
        startedAt: now - 10_000,
        updatedAt: now - 1_000,
        steps: makeSteps(1, 1, 0),
        workers: [],
      },
    };

    snap.messagesByThread[threadId] = [
      dupCardMsg as unknown as Message,
      unrelatedRunningMsg as unknown as Message,
    ];

    const settled = settleLinkedLiveTaskCardMessagesInDraft(
      snap,
      threadId,
      "tl_shared_1",
      "completed",
      now,
      (m) => emittedIds.push(m.id),
    );

    expect(settled.map((m) => m.id)).toEqual(["msg_linked_running_1"]);
    expect(emittedIds).toEqual(["msg_linked_running_1"]);
    expect(dupCardMsg.streaming).toBe(false);
    expect(dupCardMsg.liveTaskCard.phase).toBe("completed");
    expect(dupCardMsg.liveTaskCard.updatedAt).toBe(now);
    expect(dupCardMsg.liveTaskCard.steps.every((s) => s.status === "done")).toBe(true);

    // Unrelated taskLineId remains running
    expect(unrelatedRunningMsg.streaming).toBe(true);
    expect(unrelatedRunningMsg.liveTaskCard.phase).toBe("running");
  });
});
