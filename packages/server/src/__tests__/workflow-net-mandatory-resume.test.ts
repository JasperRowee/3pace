import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { WorkflowNetDefinition, WorkflowNetRun } from "@3pace/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  buildMandatoryWorkflowDirective,
  buildSplitPromptContext,
  shouldEnforceWorkflowEngine,
} from "../ai/runner.ts";
import { ThreePaceStore } from "../db.ts";
import { type RunningThreePaceServer, startThreePaceServer } from "../index.ts";
import {
  WORKFLOW_NET_RUNS_KV_KEY,
  createWorkflowNet,
  getWorkflowNetRun,
  listWorkflowNets,
  resumeInterruptedWorkflowNetRuns,
  startEphemeralWorkflowNetRun,
} from "../runtime/workflow-net.ts";

describe("Mandatory WorkflowNet Engine Orchestration & Restart Auto-Resume", () => {
  let tmpDir: string;
  let srv: RunningThreePaceServer;
  let savedDemoSeed: string | undefined;
  let savedTestMode: string | undefined;

  beforeEach(async () => {
    savedDemoSeed = process.env.THREE_PACE_DEMO_SEED;
    savedTestMode = process.env.THREE_PACE_TEST_MODE;
    process.env.THREE_PACE_TEST_MODE = "1";
    process.env.THREE_PACE_DEMO_SEED = "1";
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "3pace-wf-mandatory-"));
    srv = await startThreePaceServer({ port: 0, host: "127.0.0.1", dataDir: tmpDir });
  });

  afterEach(async () => {
    await srv.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
    if (savedDemoSeed === undefined) delete process.env.THREE_PACE_DEMO_SEED;
    else process.env.THREE_PACE_DEMO_SEED = savedDemoSeed;
    if (savedTestMode === undefined) delete process.env.THREE_PACE_TEST_MODE;
    else process.env.THREE_PACE_TEST_MODE = savedTestMode;
  });

  it("1. MCP exposes list_workflow_nets & run_ephemeral_workflow with fork/model/workMode/review/approval support", async () => {
    const mcpPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../ai/collab-mcp-server.mjs");
    const snap = srv.store.getSnapshot();
    const threadId = snap.groups[0]!.threadId;
    const botId = snap.bots[0]!.id;
    const initialNetCount = listWorkflowNets(srv.store).length;

    const child = spawn(process.execPath, [mcpPath], {
      env: {
        ...process.env,
        THREEPACE_SERVER_URL: srv.baseUrl,
        THREEPACE_THREAD_ID: threadId,
        THREEPACE_BOT_ID: botId,
      },
      stdio: ["pipe", "pipe", "pipe"],
    });

    const responses: Array<Record<string, unknown>> = [];
    let buf = "";
    const waitForResponses = (count: number) =>
      new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`Timed out waiting for ${count} MCP responses`)), 8000);
        const check = () => {
          if (responses.length >= count) {
            clearTimeout(timer);
            resolve();
          }
        };
        child.stdout.on("data", (chunk: Buffer) => {
          buf += chunk.toString("utf8");
          const lines = buf.split("\n");
          buf = lines.pop() ?? "";
          for (const line of lines) {
            if (line.trim()) {
              responses.push(JSON.parse(line) as Record<string, unknown>);
              check();
            }
          }
        });
        check();
      });

    const donePromise = waitForResponses(4);
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} })}\n`);
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} })}\n`);
    child.stdin.write(
      `${JSON.stringify({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "list_workflow_nets", arguments: {} } })}\n`,
    );
    child.stdin.write(
      `${JSON.stringify({
        jsonrpc: "2.0",
        id: 4,
        method: "tools/call",
        params: {
          name: "run_ephemeral_workflow",
          arguments: {
            name: "双路 TDD 并行 + 终审",
            taskPrompt: "实现 WorkflowNet 强制编排与重启续跑",
            dryRun: true,
            nodes: [
              {
                id: "n_fork",
                type: "fork",
                label: "双路 TDD 并行",
                workMode: "tdd",
                branches: [
                  {
                    id: "b_srv",
                    label: "服务端实现",
                    role: "Server Engineer",
                    model: "claude-opus-5-5",
                    workMode: "tdd",
                    instruction: "实现服务端核心逻辑与单测",
                  },
                  {
                    id: "b_ui",
                    label: "桌面端联动",
                    role: "Desktop Engineer",
                    model: "6.2 Astra",
                    workMode: "tdd",
                    instruction: "联调桌面端展示与交互",
                  },
                ],
              },
              {
                id: "n_review",
                type: "review",
                label: "统一终审",
                role: "Final Reviewer",
                instruction: "审查双路产出并给出验收结论：{{n_fork.output}}",
              },
              {
                id: "n_approve",
                type: "approval",
                label: "最终放行审批",
              },
            ],
          },
        },
      })}\n`,
    );

    await donePromise;
    child.kill("SIGTERM");

    const listToolsRes = responses.find((r) => r.id === 2) as {
      result?: { tools?: Array<{ name: string; inputSchema?: { required?: string[] } }> };
    };
    const tools = listToolsRes?.result?.tools ?? [];
    const listWfTool = tools.find((t) => t.name === "list_workflow_nets");
    const runEphTool = tools.find((t) => t.name === "run_ephemeral_workflow");
    expect(listWfTool).toBeDefined();
    expect(runEphTool).toBeDefined();
    expect(runEphTool?.inputSchema?.required).toEqual(["name", "taskPrompt", "nodes"]);

    const listWfRes = responses.find((r) => r.id === 3) as { result?: { content?: Array<{ text: string }> } };
    const listWfPayload = JSON.parse(listWfRes?.result?.content?.[0]?.text ?? "{}") as {
      ok?: boolean;
      nets?: Array<{ id: string; name: string; description: string; nodes: unknown[] }>;
    };
    expect(listWfPayload.ok).toBe(true);
    expect(Array.isArray(listWfPayload.nets)).toBe(true);
    expect(listWfPayload.nets!.length).toBeGreaterThanOrEqual(4);
    expect(listWfPayload.nets![0]).toMatchObject({
      id: expect.any(String),
      name: expect.any(String),
      nodes: expect.any(Array),
    });

    const runEphRes = responses.find((r) => r.id === 4) as { result?: { content?: Array<{ text: string }> } };
    const runEphPayload = JSON.parse(runEphRes?.result?.content?.[0]?.text ?? "{}") as {
      ok?: boolean;
      netId?: string;
      run?: WorkflowNetRun;
    };
    expect(runEphPayload.ok).toBe(true);
    expect(runEphPayload.netId).toMatch(/^wfeph_/);
    expect(runEphPayload.run?.status).toBe("waiting_gate");
    expect(runEphPayload.run?.nodeStates["n_fork"]?.status).toBe("done");
    expect(runEphPayload.run?.nodeStates["n_review"]?.status).toBe("done");
    expect(runEphPayload.run?.nodeStates["n_approve"]?.status).toBe("waiting_gate");
    expect(runEphPayload.run?.outputs?.["__branchModel:n_fork:b_srv"]).toBe("claude-opus-5-5");
    expect(runEphPayload.run?.outputs?.["__branchModel:n_fork:b_ui"]).toBe("6.2 Astra");

    // Ephemeral run must NOT pollute persisted workflowNets list
    expect(listWorkflowNets(srv.store).length).toBe(initialNetCount);
  });

  it("2. Mandatory WorkflowNet turn directive triggers on parallel/multi-model/TDD+review/workflow prompts and skips simple Q&A or small edits", () => {
    const positivePrompts = [
      "请并行派单，让 Opus 5.5 写服务端、6.2 Astra 写前端，全程TDD，最后做审核",
      "走工作流把这几个模块重构一下",
      "按工作流多路开发并做最终审核",
      "安排 Opus 5.5 和 6.2Astra 分别负责后端与桌面端开工",
      "全程 TDD 重构登录与权限模块",
      "把任务拆成两路并行实现，完成后统一终审",
    ];
    for (const prompt of positivePrompts) {
      expect(shouldEnforceWorkflowEngine(prompt), `expected positive: ${prompt}`).toBe(true);
      const directive = buildMandatoryWorkflowDirective(prompt);
      expect(directive).toContain("[MANDATORY WORKFLOW ENGINE]");
      expect(directive).toContain("run_ephemeral_workflow");
    }

    const negativePrompts = [
      "查一下进度",
      "把日期改成12月7号",
      "帮我看看这个报错是什么原因",
      "什么是 TDD？",
      "把按钮颜色改成蓝色",
      "现在任务状态怎么样",
    ];
    for (const prompt of negativePrompts) {
      expect(shouldEnforceWorkflowEngine(prompt), `expected negative: ${prompt}`).toBe(false);
      expect(buildMandatoryWorkflowDirective(prompt)).toBeNull();
    }

    // Verify injection into buildSplitPromptContext dynamicContext & resumeDynamicContext
    const snap = srv.store.getSnapshot();
    const group = snap.groups[0]!;
    const leadBot = snap.bots[0]!;

    const enforcedSplit = buildSplitPromptContext(
      snap,
      group.threadId,
      leadBot,
      true,
      null,
      srv.store,
      undefined,
      "并行安排 Opus 5.5 和 6.2 Astra 全程TDD开工并审核",
    );
    expect(enforcedSplit.dynamicContext).toContain("[MANDATORY WORKFLOW ENGINE]");
    expect(enforcedSplit.resumeDynamicContext).toContain("[MANDATORY WORKFLOW ENGINE]");
    expect(enforcedSplit.systemPrompt).toContain("run_ephemeral_workflow");

    const simpleSplit = buildSplitPromptContext(
      snap,
      group.threadId,
      leadBot,
      true,
      null,
      srv.store,
      undefined,
      "把日期改成12月7号",
    );
    expect(simpleSplit.dynamicContext).not.toContain("[MANDATORY WORKFLOW ENGINE]");
    expect(simpleSplit.resumeDynamicContext).not.toContain("[MANDATORY WORKFLOW ENGINE]");
  });

  it("3. resumeInterruptedWorkflowNetRuns advances interrupted parallel->review runs, skips non-running runs, and recovers ephemeral runs across store reload", async () => {
    const snap = srv.store.getSnapshot();
    const threadId = snap.groups[0]!.threadId;

    // Create a saved workflow: trigger -> parallel (2 branches) -> review
    const created = createWorkflowNet(srv.store, {
      name: "重启续跑验证流",
      kind: "run",
      enabled: true,
      threadId,
      nodes: [
        { id: "n_trigger", type: "trigger", label: "手动启动", x: 0, y: 0, config: { triggerKind: "manual" } },
        {
          id: "n_fork",
          type: "parallel",
          label: "并行开发",
          x: 200,
          y: 0,
          config: {
            branches: [
              { id: "b1", label: "分支 A", access: "write", instruction: "实现 A" },
              { id: "b2", label: "分支 B", access: "write", instruction: "实现 B" },
            ],
          },
        },
        {
          id: "n_review",
          type: "agent",
          label: "最终审核",
          x: 400,
          y: 0,
          config: { access: "read", instruction: "审核：{{n_fork.output}}" },
        },
      ],
      edges: [
        { id: "e1", from: "n_trigger", to: "n_fork" },
        { id: "e2", from: "n_fork", to: "n_review" },
      ],
    });
    expect(created.ok).toBe(true);
    const net = created.net as WorkflowNetDefinition;

    // Also start an ephemeral workflow so its definition is persisted in KV for reboot recovery
    const ephRes = await startEphemeralWorkflowNetRun(
      srv.store,
      {
        name: "临时流重启测试",
        threadId,
        nodes: [
          { id: "n_step1", type: "agent", label: "实现步骤", access: "write", instruction: "执行实现" },
          { id: "n_step2", type: "review", label: "终审步骤", instruction: "终审 {{n_step1.output}}" },
        ],
      },
      { threadId, dryRun: true },
    );
    expect(ephRes.ok).toBe(true);
    const ephNetId = ephRes.netId!;

    const now = Date.now();
    const interruptedParallelRun: WorkflowNetRun = {
      id: "wfrun_interrupted_parallel",
      netId: net.id,
      netName: net.name,
      threadId,
      kind: "run",
      status: "running",
      currentNodeId: "n_fork",
      pendingGateCardId: null,
      nodeStates: {
        n_trigger: { status: "done", output: "Triggered", startedAt: now - 5000, finishedAt: now - 4900 },
        n_fork: { status: "running", startedAt: now - 4000 },
        n_review: { status: "pending" },
      },
      outputs: {
        __dryRun: "1",
        n_trigger: "Triggered",
        "__branchStatus:n_fork:b1": "done",
        "__branchOut:n_fork:b1": "A 完成",
        "__branchBot:n_fork:b1": "BotA",
        "__branchStatus:n_fork:b2": "done",
        "__branchOut:n_fork:b2": "B 完成",
        "__branchBot:n_fork:b2": "BotB",
      },
      startedAt: now - 5000,
      finishedAt: null,
      updatedAt: now - 1000,
    };

    const interruptedEphemeralRun: WorkflowNetRun = {
      id: "wfrun_interrupted_ephemeral",
      netId: ephNetId,
      netName: "临时流重启测试",
      threadId,
      kind: "run",
      status: "running",
      currentNodeId: "n_step2",
      pendingGateCardId: null,
      nodeStates: {
        n_trigger: { status: "done", output: "Triggered", startedAt: now - 3000, finishedAt: now - 2900 },
        n_step1: { status: "done", output: "实现已完成", startedAt: now - 2800, finishedAt: now - 2000 },
        n_step2: { status: "running", startedAt: now - 1900 },
      },
      outputs: {
        __dryRun: "1",
        n_trigger: "Triggered",
        n_step1: "实现已完成",
      },
      contextSummary: "实现已完成",
      startedAt: now - 3000,
      finishedAt: null,
      updatedAt: now - 1500,
    };

    const completedRun: WorkflowNetRun = {
      ...interruptedParallelRun,
      id: "wfrun_already_completed",
      status: "completed",
      currentNodeId: null,
      finishedAt: now - 100,
    };
    const cancelledRun: WorkflowNetRun = {
      ...interruptedParallelRun,
      id: "wfrun_already_cancelled",
      status: "cancelled",
      currentNodeId: null,
      finishedAt: now - 100,
    };
    const waitingGateRun: WorkflowNetRun = {
      ...interruptedParallelRun,
      id: "wfrun_waiting_gate",
      status: "waiting_gate",
      pendingGateCardId: "card_123",
    };

    srv.store.setKv(WORKFLOW_NET_RUNS_KV_KEY, [
      interruptedParallelRun,
      interruptedEphemeralRun,
      completedRun,
      cancelledRun,
      waitingGateRun,
    ]);

    // Simulate a server reboot by opening a fresh ThreePaceStore on the same dataDir
    const rebootedStore = new ThreePaceStore(tmpDir);
    try {
      const executedNodes: string[] = [];
      const resumeRes = resumeInterruptedWorkflowNetRuns(rebootedStore, {
        async: false,
        dryRun: true,
        executeAgentNode: async (ctx) => {
          executedNodes.push(`${ctx.run.id}:${ctx.node.id}`);
          return { output: `resumed:${ctx.node.label}`, botName: "Reviewer" };
        },
      });
      await resumeRes.promise;

      expect(resumeRes.resumedRunIds).toEqual([
        "wfrun_interrupted_parallel",
        "wfrun_interrupted_ephemeral",
      ]);
      expect(resumeRes.skippedRunIds).toEqual([
        "wfrun_already_completed",
        "wfrun_already_cancelled",
        "wfrun_waiting_gate",
      ]);

      // Parallel branches were already done -> did NOT re-run n_fork; advanced straight to n_review!
      expect(executedNodes).toContain("wfrun_interrupted_parallel:n_review");
      expect(executedNodes.some((x) => x.startsWith("wfrun_interrupted_parallel:n_fork"))).toBe(false);
      expect(executedNodes).toContain("wfrun_interrupted_ephemeral:n_step2");

      const afterParallel = getWorkflowNetRun(rebootedStore, "wfrun_interrupted_parallel")!;
      expect(afterParallel.status).toBe("completed");
      expect(afterParallel.nodeStates["n_fork"]?.status).toBe("done");
      expect(afterParallel.nodeStates["n_review"]?.status).toBe("done");
      expect(afterParallel.outputs?.["n_review"]).toBe("resumed:最终审核");

      const afterEph = getWorkflowNetRun(rebootedStore, "wfrun_interrupted_ephemeral")!;
      expect(afterEph.status).toBe("completed");
      expect(afterEph.nodeStates["n_step2"]?.status).toBe("done");

      // Non-running runs untouched
      expect(getWorkflowNetRun(rebootedStore, "wfrun_already_completed")?.status).toBe("completed");
      expect(getWorkflowNetRun(rebootedStore, "wfrun_already_cancelled")?.status).toBe("cancelled");
      expect(getWorkflowNetRun(rebootedStore, "wfrun_waiting_gate")?.status).toBe("waiting_gate");

      // Idempotency: calling again does nothing
      const secondRes = resumeInterruptedWorkflowNetRuns(rebootedStore, { async: false, dryRun: true });
      await secondRes.promise;
      expect(secondRes.resumedRunIds).toEqual([]);
      expect(secondRes.finalizedRunIds).toEqual([]);
    } finally {
      rebootedStore.close();
    }
  });
});
