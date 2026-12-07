import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { TaskLineItem, WorkflowNetNode } from "@3pace/shared";
import { afterEach, describe, expect, it } from "vitest";
import { syncToolEventToTaskLineInDraft } from "../ai/runner.ts";
import { parseCliEvent } from "../ai/stream-exec.ts";
import { pickRespondingBot } from "../chat-engine.ts";
import { type RunningThreePaceServer, startThreePaceServer } from "../index.ts";
import {
  createWorkflowNet,
  resolveWorkflowNetGate,
  startWorkflowNetRun,
  synthesizeLegoBlockInstruction,
} from "../runtime/workflow-net.ts";
import { TOOL_DESCRIPTORS, invokeRegisteredTool } from "../tool-registry.ts";

const tempDirs: string[] = [];
const runningServers: RunningThreePaceServer[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

async function api<T = Record<string, unknown>>(
  baseUrl: string,
  pathname: string,
  init?: RequestInit,
): Promise<{ status: number; body: T }> {
  const res = await fetch(`${baseUrl}${pathname}`, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      ...(init?.headers ?? {}),
    },
  });
  const body = (await res.json()) as T;
  return { status: res.status, body };
}

afterEach(async () => {
  while (runningServers.length > 0) {
    const srv = runningServers.pop()!;
    await srv.close();
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // ignore cleanup errors
    }
  }
});

async function createTestBot(baseUrl: string, name: string): Promise<{ id: string; name: string; dmThreadId: string }> {
  const res = await api<{ ok: boolean; bot: { id: string; name: string; dmThreadId: string } }>(baseUrl, "/api/bots", {
    method: "POST",
    body: JSON.stringify({ name, title: `${name} Role`, engine: "claude", model: "claude-sonnet-4-6" }),
  });
  expect(res.status).toBe(200);
  return res.body.bot;
}

describe("v0.4.3 DM @AI Routing, Real-Time Sub-Task Sync & Lego Workflow Net", () => {
  it("1. pickRespondingBot keeps friend_dm silent without @Bot, routes @Bot in friend_dm, and allows @OtherBot override in bot_dm", async () => {
    const srv = await startThreePaceServer({ port: 0, dataDir: makeTempDir("3pace-v043-dm-") });
    runningServers.push(srv);
    const botA = await createTestBot(srv.baseUrl, "AlphaBot");
    const botB = await createTestBot(srv.baseUrl, "BetaBot");
    const snap = srv.store.getSnapshot();

    // Ensure a friend_dm thread exists
    const friendDmThreadId = "thr_friend_dm_test";
    snap.threads.push({
      id: friendDmThreadId,
      kind: "friend_dm",
      targetId: "fr_test_1",
      title: "Alice",
      pinned: false,
      hidden: false,
      unreadCount: 0,
      lastMessagePreview: "",
      lastMessageAt: Date.now(),
    });

    // friend_dm without @Bot -> null (pure human-to-human)
    expect(pickRespondingBot(snap, friendDmThreadId, "晚上一起吃饭吗？")).toBeNull();

    // friend_dm with @Bot -> routes to that Bot
    const friendMentioned = pickRespondingBot(snap, friendDmThreadId, `帮我们查一下 @${botB.name} 这周排期`);
    expect(friendMentioned?.id).toBe(botB.id);

    // bot_dm plain message -> routes to DM's default bot (botA)
    const botDmDefault = pickRespondingBot(snap, botA.dmThreadId, "帮我看下这个报错");
    expect(botDmDefault?.id).toBe(botA.id);

    // bot_dm with @OtherBot -> overrides default bot to botB
    const botDmOverride = pickRespondingBot(snap, botA.dmThreadId, `@${botB.name} 你来独立审一下`);
    expect(botDmOverride?.id).toBe(botB.id);
  });

  it("2. Real-time sub-task sync maps update_steps and invoke_subagent into taskLine.steps & parseCliEvent emits tool_event", async () => {
    const srv = await startThreePaceServer({ port: 0, dataDir: makeTempDir("3pace-v043-sync-") });
    runningServers.push(srv);
    const bot = await createTestBot(srv.baseUrl, "SyncBot");
    const snap = srv.store.getSnapshot();
    const threadId = bot.dmThreadId;

    const tl: TaskLineItem = {
      id: "tl_sync_test",
      threadId,
      title: "同步测试任务",
      status: "running",
      leadBotId: bot.id,
      steps: [{ id: "step_main", title: "处理中", status: "running" }],
      subagents: [],
      progressPct: 0,
      updatedAt: Date.now(),
    };
    snap.taskLines.unshift(tl);

    // 2a. update_steps sync
    const updated = syncToolEventToTaskLineInDraft(snap, threadId, tl.id, bot.id, {
      name: "default_api:update_steps",
      state: "running",
      input: {
        steps: [
          { title: "阅读源码", status: "done" },
          { title: "修改逻辑", status: "in_progress" },
          { title: "运行单测", status: "pending" },
          { title: "处理异常", status: "failed" },
        ],
      },
    });
    expect(updated).toBe(true);
    expect(tl.steps.map((s) => [s.title, s.status])).toEqual([
      ["阅读源码", "done"],
      ["修改逻辑", "running"],
      ["运行单测", "pending"],
      ["处理异常", "blocked"],
    ]);
    expect(tl.progressPct).toBe(25);

    // 2b. invoke_subagent start -> done
    syncToolEventToTaskLineInDraft(snap, threadId, tl.id, bot.id, {
      name: "invoke_subagent",
      state: "running",
      input: { Role: "Codebase Researcher", Prompt: "Inspect workflow-net.ts" },
    });
    const subStep = tl.steps.find((s) => s.id.startsWith("subagent_"));
    expect(subStep?.status).toBe("running");
    expect(subStep?.title).toContain("Codebase Researcher");

    syncToolEventToTaskLineInDraft(snap, threadId, tl.id, bot.id, {
      name: "invoke_subagent",
      state: "done",
      input: { Role: "Codebase Researcher", Prompt: "Inspect workflow-net.ts" },
    });
    expect(subStep?.status).toBe("done");

    // 2c. parseCliEvent extracts tool_event from agy step_update
    const agyLine = JSON.stringify({
      event: "step_update",
      step_update: {
        step_type: "tool",
        state: "ACTIVE",
        tool_name: "update_steps",
        tool_input: { steps: [{ title: "Step 1", status: "in_progress" }] },
      },
    });
    const parsed = parseCliEvent("antigravity-acp", agyLine);
    const te = parsed.find((e) => e.kind === "tool_event");
    expect(te && te.kind === "tool_event" ? te.tool.name : null).toBe("update_steps");
  });

  it("3. Lego workflow auto-synthesizes instructions, enforces universal requireApproval sticker + gate resume, and mirrors steps to taskLines", async () => {
    const srv = await startThreePaceServer({ port: 0, dataDir: makeTempDir("3pace-v043-lego-gate-") });
    runningServers.push(srv);
    const bot = await createTestBot(srv.baseUrl, "LegoBot");
    const threadId = bot.dmThreadId;

    // Auto-synthesized instruction check
    const dispatchNode: WorkflowNetNode = {
      id: "n_dispatch",
      type: "parallel",
      label: "两路盲选",
      x: 300,
      y: 140,
      config: {
        blockKind: "dispatch",
        dispatchCategory: "blind",
        effort: "high",
        branchDesignFirst: true,
        branchExecuteMode: "tdd",
        branchTestAfter: true,
        requireApproval: true,
      },
    };
    const synth = synthesizeLegoBlockInstruction(dispatchNode);
    expect(synth).toContain("多路盲选");
    expect(synth).toContain("高强度");
    expect(synth).toContain("TDD 测试先行");

    const created = createWorkflowNet(srv.store, {
      name: "乐高盲选审批流",
      kind: "run",
      threadId,
      nodes: [
        { id: "n_trigger", type: "trigger", label: "启动", x: 60, y: 140, config: { triggerKind: "manual" } },
        dispatchNode,
        {
          id: "n_converge",
          type: "agent",
          label: "盲审选优",
          x: 540,
          y: 140,
          config: { blockKind: "converge", convergeMode: "blind_judge", independentReview: true },
        },
      ],
      edges: [
        { id: "e_1", from: "n_trigger", to: "n_dispatch" },
        { id: "e_2", from: "n_dispatch", to: "n_converge" },
      ],
    });
    expect(created.ok && created.net).toBeTruthy();

    const started = await startWorkflowNetRun(srv.store, created.net!.id, {
      threadId,
      triggerInput: "实现登录模块",
      dryRun: true,
    });
    expect(started.ok).toBe(true);
    expect(started.run?.status).toBe("waiting_gate");
    expect(started.run?.nodeStates.n_dispatch?.status).toBe("waiting_gate");
    expect(started.run?.pendingGateCardId).toBeTruthy();

    // TaskLine synced while paused at gate
    const tlWhilePaused = srv.store.getSnapshot().taskLines.find((t) => t.id === `tl_wf_${started.run!.id}`);
    expect(tlWhilePaused).toBeTruthy();
    expect(tlWhilePaused?.status).toBe("waiting_user");
    expect(tlWhilePaused?.steps.length).toBe(2); // n_dispatch + n_converge (trigger excluded)
    expect(tlWhilePaused?.steps[0]?.status).toBe("blocked");

    // Approve gate -> resumes and completes n_converge
    const resumed = await resolveWorkflowNetGate(srv.store, started.run!.id, {
      decision: "approve",
      comment: "方案可行，进入盲审",
    });
    expect(resumed.ok).toBe(true);
    expect(resumed.run?.status).toBe("completed");
    expect(resumed.run?.nodeStates.n_dispatch?.status).toBe("done");
    expect(resumed.run?.nodeStates.n_converge?.status).toBe("done");
    expect(resumed.run?.outputs?.n_dispatch).toContain("并行完成");

    const tlDone = srv.store.getSnapshot().taskLines.find((t) => t.id === `tl_wf_${started.run!.id}`);
    expect(tlDone?.status).toBe("done");
    expect(tlDone?.progressPct).toBe(100);
    expect(tlDone?.steps.every((s) => s.status === "done")).toBe(true);
  });

  it("4. Lego return block retries target node up to returnMaxCount and stops cleanly", async () => {
    const srv = await startThreePaceServer({ port: 0, dataDir: makeTempDir("3pace-v043-return-") });
    runningServers.push(srv);
    const bot = await createTestBot(srv.baseUrl, "ReturnBot");
    const threadId = bot.dmThreadId;

    const created = createWorkflowNet(srv.store, {
      name: "打回重做上限测试",
      kind: "run",
      threadId,
      nodes: [
        { id: "n_trigger", type: "trigger", label: "启动", x: 60, y: 140, config: { triggerKind: "manual" } },
        { id: "n_exec", type: "agent", label: "执行", x: 300, y: 140, config: { blockKind: "execute", executeMode: "direct" } },
        {
          id: "n_ret",
          type: "agent",
          label: "打回重做",
          x: 540,
          y: 140,
          config: {
            blockKind: "return",
            returnTargetNodeId: "n_exec",
            returnMaxCount: 2,
            returnCondition: "always",
          },
        },
      ],
      edges: [
        { id: "e_1", from: "n_trigger", to: "n_exec" },
        { id: "e_2", from: "n_exec", to: "n_ret" },
      ],
    });

    let execCount = 0;
    const res = await startWorkflowNetRun(srv.store, created.net!.id, {
      threadId,
      executeAgentNode: async () => {
        execCount += 1;
        return { output: `exec attempt #${execCount}` };
      },
    });
    expect(res.ok).toBe(true);
    expect(res.run?.status).toBe("completed");
    // Initial run + 2 retries = 3 total executions of n_exec
    expect(execCount).toBe(3);
    expect(res.run?.nodeStates.n_ret?.status).toBe("done");
    expect(res.run?.nodeStates.n_ret?.output).toContain("2/2");
  });

  it("5. run_workflow_net is registered in tool-registry & collab-mcp-server and executes via HTTP endpoint with dynamicBlocks", async () => {
    const srv = await startThreePaceServer({ port: 0, dataDir: makeTempDir("3pace-v043-tool-") });
    runningServers.push(srv);
    const bot = await createTestBot(srv.baseUrl, "ToolBot");
    const threadId = bot.dmThreadId;

    // 5a. Registration checks
    expect(TOOL_DESCRIPTORS.some((t) => t.name === "run_workflow_net")).toBe(true);
    const mcpSource = fs.readFileSync(
      path.resolve(import.meta.dirname, "../ai/collab-mcp-server.mjs"),
      "utf8",
    );
    expect(mcpSource).toContain('name: "run_workflow_net"');
    expect(mcpSource).toContain("/api/internal/collab/run-workflow-net");

    // 5b. Tool invocation via invokeRegisteredTool
    const toolRes = invokeRegisteredTool(srv.store, {
      tool: "run_workflow_net",
      threadId,
      args: {
        netName: "临时两路盲选",
        triggerInput: "对比两种状态管理方案",
        dryRun: true,
        dynamicBlocks: [
          {
            blockKind: "dispatch",
            dispatchCategory: "blind",
            branchDesignFirst: true,
            branchExecuteMode: "tdd",
            effort: "high",
          },
          {
            blockKind: "converge",
            convergeMode: "blind_judge",
          },
        ],
      },
    });
    expect(toolRes.ok).toBe(true);
    expect(toolRes.data?.runId).toBeTruthy();
    expect(toolRes.data?.netId).toBeTruthy();
    expect(toolRes.data?.netName).toBe("临时两路盲选");

    // 5c. HTTP endpoint POST /api/internal/collab/run-workflow-net
    const httpRes = await api<{ ok: boolean; runId?: string; netId?: string; netName?: string }>(
      srv.baseUrl,
      "/api/internal/collab/run-workflow-net",
      {
        method: "POST",
        body: JSON.stringify({
          threadId,
          netName: "HTTP 动态乐高流",
          triggerInput: "执行并行拆单",
          dryRun: true,
          dynamicBlocks: [
            { blockKind: "design", effort: "medium" },
            { blockKind: "dispatch", dispatchCategory: "parallel" },
          ],
        }),
      },
    );
    expect(httpRes.status).toBe(200);
    expect(httpRes.body.ok).toBe(true);
    expect(httpRes.body.runId).toBeTruthy();
    expect(httpRes.body.netName).toBe("HTTP 动态乐高流");
  });
});
