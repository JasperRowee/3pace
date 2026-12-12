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

describe("Track B — TasksDrawerModel (2-section & strict dispatch/workflow filter)", () => {
  it("1. classifies every task strictly into running or completed only (no needs_you bucket)", () => {
    expect(classifyTask(makeTask({ status: "running" }))).toBe("running");
    expect(classifyTask(makeTask({ status: "awaiting_human" }))).toBe("running");
    expect(classifyTask(makeTask({ status: "paused" }))).toBe("running");
    expect(classifyTask(makeTask({ status: "done" }))).toBe("completed");
    expect(classifyTask(makeTask({ status: "failed", error: "boom" }))).toBe("completed");
    expect(classifyTask(makeTask({ status: "cancelled" }))).toBe("completed");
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
    expect("needsYou" in model).toBe(false);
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

  it("4. computes headerSignal as running or idle only", () => {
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

  it("8. strictly excludes ordinary 1-step front-desk chat messages and standalone needsYou/actionCards", () => {
    expect(adaptSnapshotToDrawerTasks(null)).toEqual([]);
    expect(adaptSnapshotToDrawerTasks(undefined)).toEqual([]);
    expect(adaptSnapshotToDrawerTasks({})).toEqual([]);
    expect(adaptSnapshotToDrawerTasks({ taskLines: [null, 42, { id: "missing_thread" }] })).toEqual(
      [],
    );

    const adapted = adaptSnapshotToDrawerTasks({
      taskLines: [
        {
          id: "tl_chat_1",
          threadId: "th_1",
          title: "继续",
          status: "done",
          leadBotId: "bot_1",
          createdAt: 1_000,
          updatedAt: 14_000,
          steps: [{ id: "st_1", title: "Nova · 继续", status: "done" }],
          subagents: [],
          liveTaskCard: {
            taskLineId: "tl_chat_1",
            mode: "solo",
            phase: "completed",
            title: "继续",
            startedAt: 1_000,
            updatedAt: 14_000,
            steps: [{ id: "st_1", title: "Nova · 继续", status: "done" }],
          },
        },
        {
          id: "tl_chat_2",
          threadId: "th_1",
          title: "接着讲",
          status: "running",
          leadBotId: "bot_1",
          createdAt: 2_000,
          updatedAt: 3_000,
          steps: [{ id: "st_2", title: "Nova · 接着讲", status: "running" }],
          subagents: [],
        },
      ],
      messagesByThread: {
        th_1: [
          {
            id: "msg_chat_3",
            threadId: "th_1",
            createdAt: 4_000,
            senderBotId: "bot_1",
            liveTaskCard: {
              taskLineId: "tl_chat_3",
              mode: "solo",
              phase: "completed",
              title: "理解了，继续吧",
              startedAt: 4_000,
              updatedAt: 17_000,
              steps: [{ id: "st_3", title: "Nova · 理解了，继续吧", status: "done" }],
            },
          },
          {
            id: "msg_ac_1",
            threadId: "th_1",
            createdAt: 5_000,
            senderBotId: "bot_1",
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
          kind: "permission",
          botId: "bot_1",
          summary: "执行 git push",
          createdAt: 5_000,
        },
      ],
    });

    expect(adapted).toEqual([]);
  });

  it("9. includes real dispatched assignments and workflow runs and splits cleanly into running vs completed", () => {
    const adapted = adaptSnapshotToDrawerTasks({
      workflowRuns: [
        {
          id: "wfrun_1",
          threadId: "th_1",
          netName: "周报汇总工作流",
          status: "running",
          initiatorBotId: "bot_1",
          startedAt: 10_000,
          steps: [
            { id: "n1", title: "拉取数据", status: "done" },
            { id: "n2", title: "生成总结", status: "running" },
          ],
        },
      ],
      assignments: [
        {
          id: "asgn_1",
          parentThreadId: "th_1",
          targetThreadId: "th_dm_2",
          fromBotId: "bot_1",
          toBotId: "bot_2",
          toBotName: "Coder",
          message: "修复登录鉴权单测",
          status: "done",
          resultSummary: "已修复 3 个失败用例",
          createdAt: 8_000,
          updatedAt: 9_500,
          completedAt: 9_500,
        },
      ],
      taskLines: [
        {
          id: "tl_subagent",
          threadId: "th_1",
          title: "重构抽屉",
          status: "running",
          leadBotId: "bot_1",
          createdAt: 11_000,
          updatedAt: 12_000,
          steps: [{ id: "st_1", title: "写模型", status: "running" }],
          subagents: [
            { id: "sub_1", role: "Coder", botId: "bot_2", status: "running", summary: "rg -n" },
          ],
        },
      ],
      messagesByThread: {
        th_1: [
          {
            id: "msg_wf_card",
            threadId: "th_1",
            createdAt: 6_000,
            senderBotId: "bot_1",
            liveTaskCard: {
              workflowRunId: "wfrun_msg_done",
              phase: "completed",
              title: "代码审查流水线",
              startedAt: 6_000,
              updatedAt: 7_200,
              steps: [{ id: "s1", title: "静态检查", status: "done" }],
            },
          },
          {
            id: "msg_delegated_card",
            threadId: "th_1",
            createdAt: 13_000,
            senderBotId: "bot_1",
            liveTaskCard: {
              assignmentId: "asgn_msg_run",
              delegated: true,
              phase: "running",
              title: "竞品调研委派",
              startedAt: 13_000,
              workers: [{ botId: "bot_3", role: "Researcher", status: "running" }],
            },
          },
          {
            id: "msg_ordinary_chat",
            threadId: "th_1",
            createdAt: 14_000,
            senderBotId: "bot_1",
            liveTaskCard: {
              taskLineId: "tl_ordinary",
              mode: "solo",
              phase: "completed",
              title: "继续",
              startedAt: 14_000,
              updatedAt: 15_000,
              steps: [{ id: "s_ord", title: "继续", status: "done" }],
            },
          },
        ],
      },
      artifacts: [
        {
          id: "art_1",
          threadId: "th_1",
          title: "summary.md",
          kind: "doc",
          createdByBotId: "bot_1",
          pinnedAt: 11_500,
        },
      ],
    });

    const model = buildDrawerModel({ tasks: adapted, scope: "thread", threadId: "th_1" });
    expect(model.running.map((t) => t.id)).toEqual(["asgn_msg_run", "tl_subagent", "wfrun_1"]);
    expect(model.completed.map((t) => t.id)).toEqual(["asgn_1", "wfrun_msg_done"]);
    expect(adapted.find((t) => t.id === "tl_ordinary")).toBeUndefined();
    expect(adapted.find((t) => t.id === "tl_subagent")?.fileCount).toBe(1);
    expect(model.headerSignal).toBe("running");
  });

  it("10. keeps failed and cancelled status ahead of generic liveTaskCard completed phase", () => {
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
            isWorkflow: true,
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
            workflowRunId: "wfrun_cancel",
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
            isWorkflow: true,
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

  it("11. does not trust or copy raw att.localPath on message attachments", () => {
    const adapted = adaptSnapshotToDrawerTasks({
      messagesByThread: {
        th_1: [
          {
            id: "msg_wfcard_p2p_1",
            threadId: "th_1",
            createdAt: 5_000,
            liveTaskCard: {
              taskLineId: "tl_p2p_1",
              isWorkflow: true,
              phase: "completed",
              title: "远程同步工作流",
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
