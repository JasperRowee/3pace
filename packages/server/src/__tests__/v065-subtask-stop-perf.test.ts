import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { Message, TaskLineItem } from "@3pace/shared";
import {
  cleanupHistoricalMessagesOnBoot,
  cleanupStaleP2pLiveMessages,
  ThreePaceStore,
} from "../db.ts";
import { parseCliEvent } from "../ai/stream-exec.ts";
import { stopThreadAiRun, syncToolEventToTaskLineInDraft } from "../ai/runner.ts";
import { computeUsageHeatmap } from "../runtime/usage-heatmap.ts";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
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

describe("v065 server perf, native subtask sync & stopped-message cleanup", () => {
  it("parses AGY tool_info.parameters.steps, step_index pairing, and update_focus", () => {
    const updateStepsLine = JSON.stringify({
      event: "step_update",
      step_update: {
        step_index: 4,
        step_type: "tool",
        state: "ACTIVE",
        tool_name: "update_steps",
        tool_info: {
          name: "update_steps",
          parameters: {
            steps: [
              { title: "Read server code", status: "done" },
              { title: "Patch stream parser", status: "in_progress" },
              { title: "Run vitest", status: "pending" },
            ],
          },
        },
      },
    });
    const parsedSteps = parseCliEvent("antigravity-acp", updateStepsLine);
    const teSteps = parsedSteps.find((e) => e.kind === "tool_event");
    expect(teSteps?.kind).toBe("tool_event");
    if (teSteps?.kind === "tool_event") {
      expect(teSteps.tool.name).toBe("update_steps");
      expect(teSteps.tool.toolUseId).toBe("agy_step_4");
      expect(Array.isArray(teSteps.tool.input?.steps)).toBe(true);
      expect((teSteps.tool.input?.steps as unknown[]).length).toBe(3);
    }

    const subActiveLine = JSON.stringify({
      event: "step_update",
      step_update: {
        step_index: 7,
        step_type: "tool",
        state: "ACTIVE",
        tool_name: "invoke_subagent",
        tool_info: {
          name: "invoke_subagent",
          parameters: {
            Role: "Codebase Researcher",
            Prompt: "Inspect usage-heatmap.ts",
          },
        },
      },
    });
    const subDoneLine = JSON.stringify({
      event: "step_update",
      step_update: {
        step_index: 7,
        step_type: "tool",
        state: "DONE",
        tool_name: "invoke_subagent",
        tool_info: {
          name: "invoke_subagent",
          parameters: {
            Role: "Codebase Researcher",
            Prompt: "Inspect usage-heatmap.ts",
          },
        },
      },
    });
    const activeEvt = parseCliEvent("antigravity-acp", subActiveLine).find((e) => e.kind === "tool_event");
    const doneEvt = parseCliEvent("antigravity-acp", subDoneLine).find((e) => e.kind === "tool_event");
    expect(activeEvt?.kind === "tool_event" ? activeEvt.tool.toolUseId : null).toBe("agy_step_7");
    expect(activeEvt?.kind === "tool_event" ? activeEvt.tool.state : null).toBe("running");
    expect(doneEvt?.kind === "tool_event" ? doneEvt.tool.toolUseId : null).toBe("agy_step_7");
    expect(doneEvt?.kind === "tool_event" ? doneEvt.tool.state : null).toBe("done");

    const focusLine = JSON.stringify({
      event: "step_update",
      step_update: {
        step_index: 8,
        step_type: "tool",
        state: "ACTIVE",
        tool_name: "update_focus",
        tool_info: {
          name: "update_focus",
          parameters: {
            focus: "Verifying subtask decomposition sync",
          },
        },
      },
    });
    const focusEvents = parseCliEvent("antigravity-acp", focusLine);
    expect(focusEvents.some((e) => e.kind === "status" && e.statusText === "Verifying subtask decomposition sync")).toBe(
      true,
    );
  });

  it("handles Claude TaskCreate + TaskUpdate without off-by-one, ignores nested parent_tool_use_id TodoWrite, and auto-upgrades solo liveTaskCard on active message", () => {
    const dir = makeTempDir("3pace-v065-subtask-");
    const store = new ThreePaceStore(dir);
    const snap = store.getSnapshot();
    const bot = snap.bots[0] ?? {
      id: "bot_test_claude",
      name: "Claude Test",
      engine: "claude" as const,
      model: "claude-sonnet-4-6",
      avatar: "🤖",
      role: "assistant",
      busy: false,
      createdAt: Date.now(),
    };
    if (!snap.bots.find((b) => b.id === bot.id)) {
      snap.bots.push(bot as (typeof snap.bots)[number]);
    }
    const threadId = `dm_${bot.id}`;
    const streamingMsg: Message & { streaming?: boolean } = {
      id: "msg_streaming_solo_1",
      threadId,
      role: "bot",
      kind: "text",
      senderBotId: bot.id,
      senderName: bot.name,
      text: "",
      createdAt: Date.now(),
      streaming: true,
    };
    snap.messagesByThread[threadId] = [streamingMsg];

    const tl: TaskLineItem = {
      id: "tl_claude_1",
      threadId,
      title: "Claude task decomposition",
      status: "running",
      leadBotId: bot.id,
      steps: [{ id: "st_1", title: "准备中", status: "running" }],
      subagents: [],
      progressPct: 0,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    snap.taskLines.unshift(tl);

    // 1. Nested subagent TodoWrite (with parent_tool_use_id) must NOT emit tool_event
    const nestedTodoLine = JSON.stringify({
      type: "assistant",
      parent_tool_use_id: "toolu_parent_subagent_1",
      message: {
        content: [
          {
            type: "tool_use",
            id: "toolu_nested_todo_1",
            name: "TodoWrite",
            input: {
              todos: [{ content: "Subagent internal step", status: "in_progress" }],
            },
          },
        ],
      },
    });
    const nestedEvents = parseCliEvent("claude", nestedTodoLine);
    expect(nestedEvents.filter((e) => e.kind === "tool_event")).toHaveLength(0);

    // 2. TaskCreate clears initial st_* placeholder and creates sequential sync_task_1, sync_task_2
    expect(
      syncToolEventToTaskLineInDraft(snap, threadId, tl.id, bot.id, {
        name: "TaskCreate",
        state: "running",
        toolUseId: "toolu_tc_1",
        input: { subject: "Inspect runner.ts" },
      }),
    ).toBe(true);
    expect(tl.steps.map((s) => [s.id, s.title, s.status])).toEqual([
      ["sync_task_1", "Inspect runner.ts", "pending"],
    ]);

    expect(
      syncToolEventToTaskLineInDraft(snap, threadId, tl.id, bot.id, {
        name: "TaskCreate",
        state: "running",
        toolUseId: "toolu_tc_2",
        input: { subject: "Write unit tests" },
      }),
    ).toBe(true);
    expect(tl.steps.map((s) => [s.id, s.title, s.status])).toEqual([
      ["sync_task_1", "Inspect runner.ts", "pending"],
      ["sync_task_2", "Write unit tests", "pending"],
    ]);

    // 3. >= 2 real synced steps auto-upgrades solo TaskLine to liveTaskCard on the active streaming message (no duplicate task_card)
    expect(tl.liveTaskCard).toBeDefined();
    expect(tl.cardMessageId).toBe(streamingMsg.id);
    expect(streamingMsg.liveTaskCard?.taskLineId).toBe(tl.id);
    expect(streamingMsg.liveTaskCard?.steps).toHaveLength(2);
    expect(snap.messagesByThread[threadId]).toHaveLength(1);

    // 4. TaskUpdate({ taskId: "1", status: "completed" }) updates sync_task_1 (not off-by-one)
    expect(
      syncToolEventToTaskLineInDraft(snap, threadId, tl.id, bot.id, {
        name: "TaskUpdate",
        state: "running",
        toolUseId: "toolu_tu_1",
        input: { taskId: "1", status: "completed" },
      }),
    ).toBe(true);
    expect(tl.steps[0]?.status).toBe("done");
    expect(tl.steps[1]?.status).toBe("pending");
    expect(tl.progressPct).toBe(50);
    expect(streamingMsg.liveTaskCard?.steps?.[0]?.status).toBe("done");
  });

  it("sweeps running toolCalls to done, marks 已手动停止 cards cancelled, and preserves original updatedAt on boot/stop cleanup", () => {
    const dir = makeTempDir("3pace-v065-cleanup-");
    const store = new ThreePaceStore(dir);
    const snap = store.getSnapshot();
    const bot = snap.bots[0] ?? {
      id: "bot_test_cleanup",
      name: "Cleanup Bot",
      engine: "claude" as const,
      model: "claude-sonnet-4-6",
      avatar: "🤖",
      role: "assistant",
      busy: false,
      createdAt: Date.now(),
    };
    if (!snap.bots.find((b) => b.id === bot.id)) {
      snap.bots.push(bot as (typeof snap.bots)[number]);
    }
    const threadId = `dm_${bot.id}`;
    const originalStartedAt = Date.now() - 3_600_000;
    const originalUpdatedAt = originalStartedAt + 12_000;

    const stoppedMsg = {
      id: "msg_stopped_hist_1",
      threadId,
      role: "bot" as const,
      senderBotId: bot.id,
      senderName: bot.name,
      text: "部分回答\n\n> ⏹ 已手动停止（已完成 2 项操作 · 耗时 12s）",
      createdAt: originalStartedAt,
      streaming: false,
      toolCalls: [
        { id: "tc_1", name: "read_file", status: "done", startedAt: originalStartedAt, finishedAt: originalStartedAt + 2000 },
        { id: "tc_2", name: "run_command", status: "running", startedAt: originalStartedAt + 3000 },
      ],
      liveTaskCard: {
        taskLineId: "tl_hist_1",
        mode: "solo" as const,
        specEnabled: false,
        approvalRequired: false,
        phase: "running" as const,
        leadBotId: bot.id,
        title: "Historical stopped task",
        startedAt: originalStartedAt,
        updatedAt: originalUpdatedAt,
        steps: [
          { id: "s1", title: "Step 1", status: "done" as const },
          { id: "s2", title: "Step 2", status: "running" as const },
        ],
        workers: [],
      },
    };

    const p2pStoppedMsg = {
      id: "p2p_live_stopped_1",
      threadId,
      role: "bot" as const,
      kind: "text" as const,
      senderBotId: bot.id,
      senderName: bot.name,
      text: "已手动停止",
      createdAt: originalStartedAt - 120_000,
      streaming: true,
      toolCalls: [{ id: "tc_p2p_1", name: "search", status: "running", startedAt: originalStartedAt }],
      liveTaskCard: {
        taskLineId: "tl_p2p_1",
        mode: "solo" as const,
        specEnabled: false,
        approvalRequired: false,
        phase: "running" as const,
        leadBotId: bot.id,
        title: "P2P stopped task",
        startedAt: originalStartedAt,
        updatedAt: originalUpdatedAt,
        steps: [],
        workers: [],
      },
    };

    snap.messagesByThread[threadId] = [stoppedMsg as unknown as Message, p2pStoppedMsg as unknown as Message];

    expect(cleanupStaleP2pLiveMessages(snap)).toBe(true);
    expect(p2pStoppedMsg.streaming).toBe(false);
    expect(p2pStoppedMsg.liveTaskCard.phase).toBe("cancelled");
    expect(p2pStoppedMsg.liveTaskCard.updatedAt).toBe(originalUpdatedAt);
    expect(p2pStoppedMsg.toolCalls[0]?.status).toBe("done");

    expect(cleanupHistoricalMessagesOnBoot(snap)).toBe(true);
    expect(stoppedMsg.liveTaskCard.phase).toBe("cancelled");
    expect(stoppedMsg.liveTaskCard.updatedAt).toBe(originalUpdatedAt);
    expect(stoppedMsg.liveTaskCard.steps[1]?.status).toBe("failed");
    expect(stoppedMsg.toolCalls[1]?.status).toBe("done");

    // Also test stopThreadAiRun reconcile path sweeps running toolCalls on an orphaned streaming message
    const orphanMsg = {
      id: "msg_orphan_stop_1",
      threadId,
      role: "bot" as const,
      senderBotId: bot.id,
      senderName: bot.name,
      text: "partial text",
      createdAt: Date.now(),
      streaming: true,
      toolCalls: [{ id: "tc_orphan_1", name: "edit_file", status: "running", startedAt: Date.now() }],
    };
    store.mutate("seed_orphan", (draft) => {
      (draft.messagesByThread[threadId] ??= []).push(orphanMsg as unknown as Message);
    });
    const res = stopThreadAiRun(store, threadId, bot.id);
    expect(res.ok).toBe(true);
    expect(res.stopped).toBe(true);
    const reconciled = (store.getSnapshot().messagesByThread[threadId] ?? []).find((m) => m.id === "msg_orphan_stop_1") as
      | (Message & { streaming?: boolean; toolCalls?: Array<{ status?: string }> })
      | undefined;
    expect(reconciled?.streaming).toBe(false);
    expect(reconciled?.toolCalls?.[0]?.status).toBe("done");
  });

  it("coalesces concurrent computeUsageHeatmap calls and does not starve timers", async () => {
    const dir = makeTempDir("3pace-v065-heatmap-");
    const store = new ThreePaceStore(dir);
    // Run two concurrent calls with the same options; both should resolve cleanly to identical cached/coalesced result
    const [r1, r2] = await Promise.all([
      computeUsageHeatmap(store, { scope: "3pace", days: 28, provider: "deepseek" }),
      computeUsageHeatmap(store, { scope: "3pace", days: 28, provider: "deepseek" }),
    ]);
    expect(r1.ok).toBe(true);
    expect(r2.ok).toBe(true);
    expect(r1.generatedAt).toBe(r2.generatedAt);
    expect(r1.series).toHaveLength(28);
  });
});
