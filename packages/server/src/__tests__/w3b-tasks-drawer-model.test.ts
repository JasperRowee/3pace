import { describe, expect, it } from "vitest";
import {
  adaptSnapshotToDrawerTasks,
  buildDrawerModel,
  classifyTask,
  formatCompletedSummary,
  matchesFocusTarget,
  nextFocusState,
  type DrawerTask,
} from "../../../desktop/src/views/messages/tasks/TasksDrawerModel.ts";

function makeTask(overrides: Partial<DrawerTask> = {}): DrawerTask {
  return {
    id: "task_1",
    threadId: "thread_a",
    title: "测试任务",
    workers: [],
    steps: [],
    startedAt: 1_000,
    fileCount: 0,
    files: [],
    status: "running",
    ...overrides,
  };
}

describe("Track B — TasksDrawerModel", () => {
  it("1. classifies each status into the right section and pending approval wins over running", () => {
    expect(classifyTask(makeTask({ status: "running" }))).toBe("running");
    expect(classifyTask(makeTask({ status: "awaiting_human" }))).toBe("needs_you");
    expect(classifyTask(makeTask({ status: "paused" }))).toBe("needs_you");
    expect(classifyTask(makeTask({ status: "done" }))).toBe("completed");
    expect(classifyTask(makeTask({ status: "failed", error: "boom" }))).toBe("completed");
    expect(classifyTask(makeTask({ status: "cancelled" }))).toBe("completed");

    // Pending approval (needsYou) wins even when status is "running"
    const runningWithApproval = makeTask({
      status: "running",
      needsYou: { kind: "approval", cardId: "card_1", msgId: "msg_1" },
    });
    expect(classifyTask(runningWithApproval)).toBe("needs_you");
  });

  it("2. surfaces failed tasks first in completed and preserves error", () => {
    const doneNewer = makeTask({
      id: "done_new",
      status: "done",
      startedAt: 5_000,
      endedAt: 9_000,
    });
    const failedOlder = makeTask({
      id: "failed_old",
      status: "failed",
      error: "命令退出码 1",
      startedAt: 1_000,
      endedAt: 2_000,
    });
    const cancelledMid = makeTask({
      id: "cancel_mid",
      status: "cancelled",
      startedAt: 3_000,
      endedAt: 4_000,
    });

    const model = buildDrawerModel({
      tasks: [doneNewer, cancelledMid, failedOlder],
      scope: "all",
    });

    expect(model.completed.map((t) => t.id)).toEqual(["failed_old", "done_new", "cancel_mid"]);
    expect(model.completed[0]?.error).toBe("命令退出码 1");
  });

  it("3. filters by thread vs all scope while keeping runningAllThreads independent of scope", () => {
    const tasks: DrawerTask[] = [
      makeTask({ id: "t_a_run", threadId: "thread_a", status: "running" }),
      makeTask({ id: "t_b_run_1", threadId: "thread_b", status: "running" }),
      makeTask({ id: "t_b_run_2", threadId: "thread_b", status: "running" }),
      makeTask({ id: "t_b_done", threadId: "thread_b", status: "done" }),
    ];

    const threadModel = buildDrawerModel({ tasks, scope: "thread", threadId: "thread_a" });
    expect(threadModel.running.map((t) => t.id)).toEqual(["t_a_run"]);
    expect(threadModel.completed).toHaveLength(0);
    expect(threadModel.counts.running).toBe(1);
    expect(threadModel.counts.runningAllThreads).toBe(3);

    const allModel = buildDrawerModel({ tasks, scope: "all", threadId: "thread_a" });
    expect(allModel.running).toHaveLength(3);
    expect(allModel.completed).toHaveLength(1);
    expect(allModel.counts.running).toBe(3);
    expect(allModel.counts.runningAllThreads).toBe(3);
  });

  it("4. computes headerSignal with priority needs_you > running > idle", () => {
    const idle = buildDrawerModel({
      tasks: [makeTask({ status: "done" })],
      scope: "all",
    });
    expect(idle.headerSignal).toBe("idle");

    const running = buildDrawerModel({
      tasks: [makeTask({ id: "r1", status: "running" }), makeTask({ id: "d1", status: "done" })],
      scope: "all",
    });
    expect(running.headerSignal).toBe("running");

    const needsYou = buildDrawerModel({
      tasks: [
        makeTask({ id: "r1", status: "running" }),
        makeTask({
          id: "n1",
          status: "awaiting_human",
          needsYou: { kind: "approval", cardId: "ac_1" },
        }),
      ],
      scope: "all",
    });
    expect(needsYou.headerSignal).toBe("needs_you");
  });

  it("5. matchesFocusTarget handles id, runId, msgId, and msg_wfcard_<runId>", () => {
    const task = makeTask({
      id: "task_abc",
      runId: "run_42",
      msgId: "msg_99",
    });

    expect(matchesFocusTarget(task, "task_abc")).toBe(true);
    expect(matchesFocusTarget(task, "run_42")).toBe(true);
    expect(matchesFocusTarget(task, "msg_99")).toBe(true);
    expect(matchesFocusTarget(task, "msg_wfcard_run_42")).toBe(true);
    expect(matchesFocusTarget(task, "  msg_wfcard_run_42  ")).toBe(true);
    expect(matchesFocusTarget(task, "msg_wfcard_other")).toBe(false);
    expect(matchesFocusTarget(task, "")).toBe(false);
  });

  it("6. nextFocusState always bumps nonce even on repeated target with identical timestamp", () => {
    const first = nextFocusState(null, "run_42", 1_700_000_000);
    expect(first).toEqual({ target: "run_42", nonce: 1_700_000_000 });

    const secondSameNow = nextFocusState(first, "run_42", 1_700_000_000);
    expect(secondSameNow.target).toBe("run_42");
    expect(secondSameNow.nonce).toBeGreaterThan(first.nonce);

    const thirdEarlierNow = nextFocusState(secondSameNow, "run_42", 100);
    expect(thirdEarlierNow.target).toBe("run_42");
    expect(thirdEarlierNow.nonce).toBeGreaterThan(secondSameNow.nonce);
  });

  it("7. formatCompletedSummary formats title, steps, duration, and files cleanly", () => {
    const full = makeTask({
      title: "构建发布包",
      status: "done",
      steps: [
        { id: "s1", title: "编译", status: "done" },
        { id: "s2", title: "测试", status: "done" },
        { id: "s3", title: "打包", status: "done" },
      ],
      startedAt: 10_000,
      endedAt: 93_000, // 83s = 1m23s
      fileCount: 2,
      files: [],
    });
    expect(formatCompletedSummary(full)).toBe("构建发布包 · 3 步 · 1m23s · 2 文件");

    const shortNoFiles = makeTask({
      title: "快速检查",
      status: "done",
      steps: [{ id: "s1", title: "检查", status: "done" }],
      startedAt: 1_000,
      endedAt: 16_000, // 15s
      fileCount: 0,
      files: [],
    });
    expect(formatCompletedSummary(shortNoFiles)).toBe("快速检查 · 1 步 · 15s");
  });

  it("8. adaptSnapshotToDrawerTasks tolerates missing/malformed fields and adapts real slices", () => {
    expect(adaptSnapshotToDrawerTasks(null)).toEqual([]);
    expect(adaptSnapshotToDrawerTasks(undefined)).toEqual([]);
    expect(adaptSnapshotToDrawerTasks({})).toEqual([]);
    expect(adaptSnapshotToDrawerTasks({ taskLines: [null, 42, { id: "missing_thread" }] })).toEqual(
      [],
    );

    const adapted = adaptSnapshotToDrawerTasks({
      taskLines: [
        {
          id: "tl_1",
          threadId: "th_1",
          title: "重构抽屉",
          status: "running",
          leadBotId: "bot_1",
          createdAt: 1_000,
          updatedAt: 2_000,
          steps: [{ id: "st_1", title: "写模型", status: "done" }],
          subagents: [{ id: "sub_1", role: "Coder", botId: "bot_2", status: "running", summary: "rg -n" }],
        },
      ],
      messagesByThread: {
        th_1: [
          {
            id: "msg_ac_1",
            threadId: "th_1",
            createdAt: 2_500,
            senderBotId: "bot_1",
            senderName: "Nova",
            actionCard: {
              id: "ac_1",
              kind: "permission_confirm",
              status: "pending",
              botId: "bot_1",
              botName: "Nova",
              actionSummary: "执行 git push",
            },
          },
        ],
      },
      needsYou: [
        {
          id: "ny_1",
          threadId: "th_1",
          actionCardId: "ac_1",
          taskLineId: "tl_1",
          kind: "permission",
          botId: "bot_1",
          botName: "Nova",
          summary: "执行 git push",
          createdAt: 2_500,
        },
      ],
      artifacts: [
        {
          id: "art_1",
          threadId: "th_1",
          title: "summary.md",
          kind: "doc",
          createdByBotId: "bot_1",
          pinnedAt: 2_200,
        },
      ],
    });

    expect(adapted).toHaveLength(1);
    const task = adapted[0]!;
    expect(task.id).toBe("tl_1");
    expect(task.needsYou?.kind).toBe("approval");
    expect(task.needsYou?.cardId).toBe("ac_1");
    expect(task.needsYou?.msgId).toBe("msg_ac_1");
    expect(task.fileCount).toBe(1);
    expect(task.files[0]?.name).toBe("summary.md");
    expect(classifyTask(task)).toBe("needs_you");
  });

  it("9. keeps failed and cancelled status ahead of generic liveTaskCard completed phase", () => {
    const adapted = adaptSnapshotToDrawerTasks({
      taskLines: [
        {
          id: "tl_failed",
          threadId: "th_1",
          title: "部署脚本",
          status: "failed",
          error: "exit code 127",
          createdAt: 1_000,
          updatedAt: 2_000,
          liveTaskCard: {
            taskLineId: "tl_failed",
            phase: "completed",
            title: "部署脚本",
          },
        },
        {
          id: "tl_cancelled",
          threadId: "th_1",
          title: "已取消构建",
          status: "cancelled",
          createdAt: 1_500,
          updatedAt: 2_500,
          liveTaskCard: {
            taskLineId: "tl_cancelled",
            phase: "completed",
            title: "已取消构建",
          },
        },
        {
          id: "tl_done",
          threadId: "th_1",
          title: "成功构建",
          status: "done",
          createdAt: 3_000,
          updatedAt: 4_000,
          liveTaskCard: {
            taskLineId: "tl_done",
            phase: "completed",
            title: "成功构建",
          },
        },
      ],
    });

    const byId = new Map(adapted.map((t) => [t.id, t]));
    expect(byId.get("tl_failed")?.status).toBe("failed");
    expect(byId.get("tl_failed")?.error).toBe("exit code 127");
    expect(byId.get("tl_cancelled")?.status).toBe("cancelled");
    expect(byId.get("tl_done")?.status).toBe("done");

    const model = buildDrawerModel({ tasks: adapted, scope: "all" });
    expect(model.completed.map((t) => t.id)).toEqual(["tl_failed", "tl_done", "tl_cancelled"]);
  });

  it("10. distinguishes workflow taskLineId approvals from genuine actionCardId approvals", () => {
    const adapted = adaptSnapshotToDrawerTasks({
      taskLines: [
        {
          id: "tl_wf_approve",
          threadId: "th_1",
          title: "发布工作流",
          status: "waiting_user",
          createdAt: 1_000,
          liveTaskCard: {
            taskLineId: "tl_wf_approve",
            phase: "awaiting_approval",
            title: "发布工作流",
          },
        },
      ],
      needsYou: [
        {
          id: "ny_wf_1",
          threadId: "th_1",
          taskLineId: "tl_wf_approve",
          kind: "approval",
          summary: "请确认执行发布工作流",
          createdAt: 1_200,
        },
        {
          id: "ny_ac_1",
          threadId: "th_1",
          actionCardId: "ac_real_1",
          kind: "permission",
          summary: "允许写入文件",
          createdAt: 1_300,
        },
      ],
    });

    const wfTask = adapted.find((t) => t.id === "tl_wf_approve");
    expect(wfTask?.needsYou?.kind).toBe("approval");
    expect(wfTask?.needsYou?.taskLineId).toBe("tl_wf_approve");
    expect(wfTask?.needsYou?.cardId).toBeUndefined();
    expect(matchesFocusTarget(wfTask!, "tl_wf_approve")).toBe(true);

    const acTask = adapted.find((t) => t.needsYou?.cardId === "ac_real_1");
    expect(acTask?.needsYou?.kind).toBe("approval");
    expect(acTask?.needsYou?.cardId).toBe("ac_real_1");
    expect(acTask?.needsYou?.taskLineId).toBeUndefined();
  });

  it("11. does not trust or copy raw att.localPath on message attachments", () => {
    const adapted = adaptSnapshotToDrawerTasks({
      messagesByThread: {
        th_1: [
          {
            id: "msg_p2p_1",
            threadId: "th_1",
            createdAt: 5_000,
            liveTaskCard: {
              taskLineId: "tl_p2p_1",
              phase: "completed",
              title: "远程同步任务",
            },
            attachments: [
              {
                id: "att_evil",
                name: "report.pdf",
                kind: "file",
                localPath: "/etc/passwd",
                url: "/api/attachments/att_evil/report.pdf",
                mimeType: "application/pdf",
                sizeBytes: 1024,
              },
            ],
          },
        ],
      },
    });

    expect(adapted).toHaveLength(1);
    const file = adapted[0]?.files[0];
    expect(file?.name).toBe("report.pdf");
    expect(file?.url).toBe("/api/attachments/att_evil/report.pdf");
    expect(file?.localPath).toBeUndefined();
    expect(file?.path).toBeUndefined();
  });
});
