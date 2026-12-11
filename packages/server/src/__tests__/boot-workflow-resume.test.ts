import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Bot, LiveTaskCardPayload, Message } from "@3pace/shared";
import { afterEach, describe, expect, it } from "vitest";
import { continueStoppedBotMessage } from "../chat-engine.ts";
import { ThreePaceStore } from "../db.ts";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function makeBot(id: string, isRemoteFriendBot = false): Bot {
  return {
    id,
    name: isRemoteFriendBot ? "RemoteBot" : `LocalBot_${id}`,
    title: "Engineer",
    ownerId: isRemoteFriendBot ? "friend_1" : "user_me",
    ownerName: isRemoteFriendBot ? "Friend" : "Owner",
    ownerDeviceName: "Mac",
    dmThreadId: `dm_${id}`,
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
    isRemoteFriendBot,
    createdAt: Date.now(),
  };
}

function makeRunningCard(opts: {
  taskLineId: string;
  botId: string;
  title: string;
  startedAt: number;
  updatedAt: number;
  steps: NonNullable<LiveTaskCardPayload["steps"]>;
}): LiveTaskCardPayload {
  return {
    taskLineId: opts.taskLineId,
    mode: "solo",
    specEnabled: false,
    approvalRequired: false,
    phase: "running",
    leadBotId: opts.botId,
    title: opts.title,
    startedAt: opts.startedAt,
    updatedAt: opts.updatedAt,
    steps: opts.steps,
    workers: [],
  };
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

describe("boot automatic checkpoint resume for interrupted workflows", () => {
  it("queues <30min interrupted local-bot workflows, deduplicates per (threadId, botId), and skips >30min stale / stopped / remote cards", () => {
    const dataDir = makeTempDir("3pace-boot-resume-");
    const store1 = new ThreePaceStore(dataDir);
    const localBot = makeBot("bot_local_resume", false);
    const staleBot = makeBot("bot_local_stale", false);
    const remoteBot = makeBot("bot_remote_resume", true);

    const now = Date.now();
    const recentUpdatedAt = now - 5 * 60_000; // 5 min ago (<30 min)
    const olderRecentUpdatedAt = now - 10 * 60_000; // 10 min ago (<30 min, older than recentUpdatedAt)
    const staleUpdatedAt = now - 45 * 60_000; // 45 min ago (>30 min)

    store1.mutate("seed_interrupted_workflows", (draft) => {
      draft.bots.push(localBot, staleBot, remoteBot);
      for (const bot of [localBot, staleBot, remoteBot]) {
        draft.threads.push({
          id: bot.dmThreadId,
          kind: "bot_dm",
          targetId: bot.id,
          title: bot.name,
          pinned: false,
          hidden: false,
          unreadCount: 0,
          lastMessagePreview: "",
          lastMessageAt: now,
        });
      }

      // 1. Two recent interrupted cards for the same (threadId, botId) -> only latest should be queued
      draft.messagesByThread[localBot.dmThreadId] = [
        {
          id: "msg_recent_earlier",
          threadId: localBot.dmThreadId,
          role: "bot",
          kind: "text",
          senderBotId: localBot.id,
          senderName: localBot.name,
          text: "正在执行早期任务...",
          createdAt: olderRecentUpdatedAt - 10_000,
          liveTaskCard: makeRunningCard({
            taskLineId: "tl_recent_earlier",
            botId: localBot.id,
            title: "Earlier Workflow",
            startedAt: olderRecentUpdatedAt - 10_000,
            updatedAt: olderRecentUpdatedAt,
            steps: [
              { id: "s1", title: "Step A", status: "done" },
              { id: "s2", title: "Step B", status: "running" },
            ],
          }),
        } as Message,
        {
          id: "msg_recent_latest",
          threadId: localBot.dmThreadId,
          role: "bot",
          kind: "text",
          senderBotId: localBot.id,
          senderName: localBot.name,
          text: "已完成前两步，正在执行第三步...",
          createdAt: recentUpdatedAt - 30_000,
          liveTaskCard: makeRunningCard({
            taskLineId: "tl_recent_latest",
            botId: localBot.id,
            title: "Latest Workflow",
            startedAt: recentUpdatedAt - 30_000,
            updatedAt: recentUpdatedAt,
            steps: [
              { id: "s1", title: "分析需求", status: "done" },
              { id: "s2", title: "修改代码", status: "done" },
              { id: "s3", title: "运行测试", status: "running" },
              { id: "s4", title: "汇总报告", status: "pending" },
            ],
          }),
        } as Message,
        // Manually stopped recent card -> should NOT be queued
        {
          id: "msg_manually_stopped",
          threadId: localBot.dmThreadId,
          role: "bot",
          kind: "text",
          senderBotId: localBot.id,
          senderName: localBot.name,
          text: "已手动停止",
          createdAt: now - 60_000,
          liveTaskCard: makeRunningCard({
            taskLineId: "tl_stopped",
            botId: localBot.id,
            title: "Stopped Workflow",
            startedAt: now - 120_000,
            updatedAt: now - 60_000,
            steps: [{ id: "s1", title: "Step 1", status: "running" }],
          }),
        } as Message,
      ];

      // 2. Stale (>30min) running card -> settles to cancelled, NOT queued
      draft.messagesByThread[staleBot.dmThreadId] = [
        {
          id: "msg_stale_45m",
          threadId: staleBot.dmThreadId,
          role: "bot",
          kind: "text",
          senderBotId: staleBot.id,
          senderName: staleBot.name,
          text: "很久之前中断的任务...",
          createdAt: staleUpdatedAt - 10_000,
          liveTaskCard: makeRunningCard({
            taskLineId: "tl_stale_45m",
            botId: staleBot.id,
            title: "Stale Workflow",
            startedAt: staleUpdatedAt - 10_000,
            updatedAt: staleUpdatedAt,
            steps: [
              { id: "s1", title: "Old Step 1", status: "done" },
              { id: "s2", title: "Old Step 2", status: "running" },
            ],
          }),
        } as Message,
      ];

      // 3. Remote friend bot recent running card -> NOT queued
      draft.messagesByThread[remoteBot.dmThreadId] = [
        {
          id: "msg_remote_recent",
          threadId: remoteBot.dmThreadId,
          role: "bot",
          kind: "text",
          senderBotId: remoteBot.id,
          senderName: remoteBot.name,
          text: "远程机器人执行中...",
          createdAt: recentUpdatedAt - 5_000,
          liveTaskCard: makeRunningCard({
            taskLineId: "tl_remote_recent",
            botId: remoteBot.id,
            title: "Remote Workflow",
            startedAt: recentUpdatedAt - 5_000,
            updatedAt: recentUpdatedAt,
            steps: [{ id: "s1", title: "Remote Step", status: "running" }],
          }),
        } as Message,
      ];
    });

    store1.close();

    // Reopen store to simulate server boot after restart
    const store2 = new ThreePaceStore(dataDir);
    const queued = store2.consumeInterruptedWorkflowsToResume();

    expect(queued).toHaveLength(1);
    expect(queued[0]).toEqual({
      threadId: localBot.dmThreadId,
      messageId: "msg_recent_latest",
      botId: localBot.id,
      title: "Latest Workflow",
      completedSteps: ["分析需求", "修改代码"],
      pendingSteps: ["运行测试", "汇总报告"],
    });

    // Queue is drained after consume
    expect(store2.consumeInterruptedWorkflowsToResume()).toEqual([]);

    // Persisted cards were still cleanly settled to cancelled
    const snap2 = store2.getSnapshot();
    const settledRecent = snap2.messagesByThread[localBot.dmThreadId]?.find(
      (m) => m.id === "msg_recent_latest",
    );
    expect(settledRecent?.liveTaskCard?.phase).toBe("cancelled");

    const settledStale = snap2.messagesByThread[staleBot.dmThreadId]?.find(
      (m) => m.id === "msg_stale_45m",
    );
    expect(settledStale?.liveTaskCard?.phase).toBe("cancelled");

    // Verify continueStoppedBotMessage accepts customPrompt cleanly
    const prevTestMode = process.env.THREE_PACE_TEST_MODE;
    process.env.THREE_PACE_TEST_MODE = "1";
    try {
      const customPrompt =
        "应用刚刚完成重启更新，你的上一轮工作流被临时打断。已完成步骤：[分析需求、修改代码]。未完成步骤：[运行测试、汇总报告]。请直接从中断处接着往下执行剩余步骤，不要重复已完成的工作。";
      const res = continueStoppedBotMessage(store2, localBot.dmThreadId, {
        messageId: "msg_recent_latest",
        botId: localBot.id,
        reuseMessageId: "msg_recent_latest",
        resumeMode: "background",
        customPrompt,
      });
      expect(res.ok).toBe(true);
      if (res.ok) {
        expect(res.continuationPrompt).toContain(customPrompt);
      }
    } finally {
      if (prevTestMode === undefined) {
        delete process.env.THREE_PACE_TEST_MODE;
      } else {
        process.env.THREE_PACE_TEST_MODE = prevTestMode;
      }
      store2.close();
    }
  });
});
