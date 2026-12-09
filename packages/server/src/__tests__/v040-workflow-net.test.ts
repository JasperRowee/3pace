import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type {
  AppBootstrapSnapshot,
  Message,
  WorkflowNetDefinition,
  WorkflowNetRun,
} from "@3pace/shared";
import { afterEach, describe, expect, it } from "vitest";
import { type RunningThreePaceServer, startThreePaceServer } from "../index.ts";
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

describe("v0.4.0 Unified Workflow Net Engine, AI Generator, Scheduler & Bot Tool", () => {
  it("1. Built-in templates listed + CRUD (POST/PATCH/DELETE /api/workflow-nets) + included in GET /api/bootstrap", async () => {
    const srv = await startThreePaceServer({
      port: 0,
      dataDir: makeTempDir("3pace-wfnet-crud-"),
    });
    runningServers.push(srv);

    // Bootstrap includes workflowNets & workflowNetRuns
    const boot = await api<AppBootstrapSnapshot>(srv.baseUrl, "/api/bootstrap");
    expect(boot.status).toBe(200);
    expect(Array.isArray(boot.body.workflowNets)).toBe(true);
    expect(Array.isArray(boot.body.workflowNetRuns)).toBe(true);
    const ids = (boot.body.workflowNets ?? []).map((n) => n.id);
    // v0.5.0 replaced the original v0.4.0 presets with 8 curated built-in workflows
    expect((boot.body.workflowNets ?? []).filter((n) => n.builtIn).map((n) => n.id)).toEqual([
      "tpl_design_direct",
      "tpl_design_approve_parallel_tdd_review",
      "tpl_blind_design_direct",
      "tpl_design_parallel_tdd_verify_loop",
      "tpl_parallel_direct_cross_review",
      "tpl_diagnose_fix_verify",
      "tpl_multi_client_parallel_verify",
      "tpl_script_watchdog",
    ]);

    // GET /api/workflow-nets
    const listRes = await api<{ ok: boolean; workflowNets: WorkflowNetDefinition[] }>(
      srv.baseUrl,
      "/api/workflow-nets",
    );
    expect(listRes.status).toBe(200);
    expect(listRes.body.ok).toBe(true);
    expect(listRes.body.workflowNets.length).toBeGreaterThanOrEqual(4);

    // POST /api/workflow-nets
    const createRes = await api<{ ok: boolean; net: WorkflowNetDefinition }>(
      srv.baseUrl,
      "/api/workflow-nets",
      {
        method: "POST",
        body: JSON.stringify({
          name: "测试临时编排",
          kind: "run",
          nodes: [
            { id: "n1", type: "trigger", label: "开始", x: 60, y: 140, config: { triggerKind: "manual" } },
            { id: "n2", type: "agent", label: "调研", x: 300, y: 140, config: { access: "read" } },
          ],
          edges: [{ id: "e1", from: "n1", to: "n2" }],
        }),
      },
    );
    expect(createRes.status).toBe(200);
    expect(createRes.body.ok).toBe(true);
    const createdId = createRes.body.net.id;
    expect(createdId).toBeTruthy();

    // PATCH /api/workflow-nets/:id
    const patchRes = await api<{ ok: boolean; net: WorkflowNetDefinition }>(
      srv.baseUrl,
      `/api/workflow-nets/${encodeURIComponent(createdId)}`,
      {
        method: "PATCH",
        body: JSON.stringify({ name: "测试临时编排-已更新", enabled: false }),
      },
    );
    expect(patchRes.status).toBe(200);
    expect(patchRes.body.net.name).toBe("测试临时编排-已更新");
    expect(patchRes.body.net.enabled).toBe(false);

    // DELETE /api/workflow-nets/:id
    const delRes = await api<{ ok: boolean; deletedId: string }>(
      srv.baseUrl,
      `/api/workflow-nets/${encodeURIComponent(createdId)}`,
      { method: "DELETE" },
    );
    expect(delRes.status).toBe(200);
    expect(delRes.body.ok).toBe(true);
    expect(delRes.body.deletedId).toBe(createdId);

    const afterList = await api<{ ok: boolean; workflowNets: WorkflowNetDefinition[] }>(
      srv.baseUrl,
      "/api/workflow-nets",
    );
    expect(afterList.body.workflowNets.some((n) => n.id === createdId)).toBe(false);
  });

  it("2. AI one-sentence generator parses email trigger, bot, gate, and post_message cleanly", async () => {
    const srv = await startThreePaceServer({
      port: 0,
      dataDir: makeTempDir("3pace-wfnet-gen-"),
    });
    runningServers.push(srv);

    const genRes = await api<{ ok: boolean; net: WorkflowNetDefinition }>(
      srv.baseUrl,
      "/api/workflow-nets/generate",
      {
        method: "POST",
        body: JSON.stringify({
          prompt: "收到 bit2go 邮件就交给 Simon 分析，出报告后找我审批再发到群里",
        }),
      },
    );
    expect(genRes.status).toBe(200);
    expect(genRes.body.ok).toBe(true);
    const net = genRes.body.net;
    expect(net.kind).toBe("standing");

    const types = net.nodes.map((n) => n.type);
    expect(types).toEqual(["trigger", "agent", "gate", "action"]);

    const [triggerNode, agentNode, gateNode, actionNode] = net.nodes;
    expect(triggerNode?.config.triggerKind).toBe("email");
    expect(triggerNode?.config.matchFilter).toBe("bit2go");
    expect(agentNode?.type).toBe("agent");
    // If Simon exists in seeded bots, botId/botName are wired
    const simonBot = srv.store.getSnapshot().bots.find((b) => b.name.toLowerCase() === "simon");
    if (simonBot) {
      expect(agentNode?.config.botId).toBe(simonBot.id);
      expect(agentNode?.config.botName).toBe(simonBot.name);
    }
    expect(gateNode?.config.approverKind).toBe("requester");
    expect(actionNode?.config.actionKind).toBe("post_message");

    // Auto-layout horizontal coordinates & edges
    expect(net.nodes.map((n) => n.x)).toEqual([60, 300, 540, 780]);
    expect(net.edges.length).toBe(3);
  });

  it("3. Real DAG execution with parallel + gate pause + approve resumes and completes downstream post_message", async () => {
    const srv = await startThreePaceServer({
      port: 0,
      dataDir: makeTempDir("3pace-wfnet-run-"),
    });
    runningServers.push(srv);

    const snap0 = srv.store.getSnapshot();
    const targetThreadId =
      snap0.groups[0]?.threadId ?? snap0.threads[0]?.id ?? snap0.bots[0]?.dmThreadId ?? "thr_wfnet_test";

    // Create a net: trigger -> parallel (2 branches) -> gate(requester) -> action(post_message)
    const createRes = await api<{ ok: boolean; net: WorkflowNetDefinition }>(
      srv.baseUrl,
      "/api/workflow-nets",
      {
        method: "POST",
        body: JSON.stringify({
          name: "并行开发与审批发布",
          kind: "run",
          threadId: targetThreadId,
          nodes: [
            { id: "n_trig", type: "trigger", label: "手动启动", x: 60, y: 140, config: { triggerKind: "manual" } },
            {
              id: "n_par",
              type: "parallel",
              label: "并行派单",
              x: 300,
              y: 140,
              config: {
                branches: [
                  { id: "b1", label: "服务端", access: "write", instruction: "完成 API" },
                  { id: "b2", label: "前端", access: "write", instruction: "完成 UI" },
                ],
              },
            },
            { id: "n_gate", type: "gate", label: "派单人审批", x: 540, y: 140, config: { approverKind: "requester" } },
            {
              id: "n_post",
              type: "action",
              label: "发布通知",
              x: 780,
              y: 140,
              config: {
                actionKind: "post_message",
                targetThreadId,
                messageTemplate: "审批通过并发布：{{summary}}",
              },
            },
          ],
          edges: [
            { id: "e1", from: "n_trig", to: "n_par" },
            { id: "e2", from: "n_par", to: "n_gate" },
            { id: "e3", from: "n_gate", to: "n_post" },
          ],
        }),
      },
    );
    expect(createRes.status).toBe(200);
    const netId = createRes.body.net.id;

    // Run net -> should pause at gate
    const runRes = await api<{ ok: boolean; run: WorkflowNetRun }>(
      srv.baseUrl,
      `/api/workflow-nets/${encodeURIComponent(netId)}/run`,
      {
        method: "POST",
        body: JSON.stringify({ threadId: targetThreadId }),
      },
    );
    expect(runRes.status).toBe(200);
    expect(runRes.body.ok).toBe(true);
    const pausedRun = runRes.body.run;
    expect(pausedRun.status).toBe("waiting_gate");
    expect(pausedRun.nodeStates.n_trig?.status).toBe("done");
    expect(pausedRun.nodeStates.n_par?.status).toBe("done");
    expect(pausedRun.nodeStates.n_gate?.status).toBe("waiting_gate");
    expect(pausedRun.nodeStates.n_post?.status).toBe("pending");
    expect(pausedRun.pendingGateCardId).toBeTruthy();

    // Verify a real ActionCard was created in the thread
    const msgsBefore = srv.store.getSnapshot().messagesByThread[targetThreadId] ?? [];
    const gateCardMsg = msgsBefore.find((m: Message) => m.actionCard?.id === pausedRun.pendingGateCardId);
    expect(gateCardMsg).toBeTruthy();
    expect(gateCardMsg?.actionCard?.status).toBe("pending");
    expect(gateCardMsg?.actionCard?.approvalScope).toBe("business");

    // Approve gate -> resumes and runs downstream post_message to completion
    const approveRes = await api<{ ok: boolean; run: WorkflowNetRun }>(
      srv.baseUrl,
      `/api/workflow-nets/runs/${encodeURIComponent(pausedRun.id)}/gate`,
      {
        method: "POST",
        body: JSON.stringify({ decision: "approve", comment: "LGTM" }),
      },
    );
    expect(approveRes.status).toBe(200);
    expect(approveRes.body.ok).toBe(true);
    expect(approveRes.body.run.status).toBe("completed");
    expect(approveRes.body.run.nodeStates.n_gate?.status).toBe("done");
    expect(approveRes.body.run.nodeStates.n_post?.status).toBe("done");

    // Verify ActionCard is resolved and post_message appended a real message
    const msgsAfter = srv.store.getSnapshot().messagesByThread[targetThreadId] ?? [];
    const resolvedCard = msgsAfter.find((m: Message) => m.actionCard?.id === pausedRun.pendingGateCardId);
    expect(resolvedCard?.actionCard?.status).toBe("approved_once");
    expect(msgsAfter.some((m: Message) => m.kind === "text" && m.text.includes("审批通过并发布："))).toBe(true);

    // GET /api/workflow-nets/runs lists the completed run
    const runsRes = await api<{ ok: boolean; runs: WorkflowNetRun[] }>(
      srv.baseUrl,
      `/api/workflow-nets/runs?netId=${encodeURIComponent(netId)}`,
    );
    expect(runsRes.status).toBe(200);
    expect(runsRes.body.runs.some((r) => r.id === pausedRun.id && r.status === "completed")).toBe(true);
  });

  it("4. Real loop with verifyCommand exits on round 1 + zero-AI script runs exit 0 + /Applications/3pace.app is blocked", async () => {
    const srv = await startThreePaceServer({
      port: 0,
      dataDir: makeTempDir("3pace-wfnet-loop-"),
    });
    runningServers.push(srv);

    // Safe loop + script net
    const safeCreate = await api<{ ok: boolean; net: WorkflowNetDefinition }>(
      srv.baseUrl,
      "/api/workflow-nets",
      {
        method: "POST",
        body: JSON.stringify({
          name: "循环验收与脚本执行",
          kind: "run",
          nodes: [
            { id: "n1", type: "trigger", label: "启动", x: 60, y: 140, config: { triggerKind: "manual" } },
            {
              id: "n2",
              type: "loop",
              label: "验收循环",
              x: 300,
              y: 140,
              config: { maxRounds: 3, verifyCommand: "echo ok" },
            },
            {
              id: "n3",
              type: "action",
              label: "零 AI 脚本",
              x: 540,
              y: 140,
              config: { actionKind: "script", command: "echo script_ok" },
            },
          ],
          edges: [
            { id: "e1", from: "n1", to: "n2" },
            { id: "e2", from: "n2", to: "n3" },
          ],
        }),
      },
    );
    expect(safeCreate.status).toBe(200);

    const safeRun = await api<{ ok: boolean; run: WorkflowNetRun }>(
      srv.baseUrl,
      `/api/workflow-nets/${encodeURIComponent(safeCreate.body.net.id)}/run`,
      { method: "POST", body: JSON.stringify({}) },
    );
    expect(safeRun.status).toBe(200);
    expect(safeRun.body.run.status).toBe("completed");
    expect(safeRun.body.run.nodeStates.n2?.status).toBe("done");
    expect(safeRun.body.run.nodeStates.n2?.output).toContain("Round 1: exit=0");
    expect(safeRun.body.run.nodeStates.n2?.output).not.toContain("Round 2");
    expect(safeRun.body.run.nodeStates.n3?.status).toBe("done");
    expect(safeRun.body.run.nodeStates.n3?.output).toContain("exit=0");
    expect(safeRun.body.run.nodeStates.n3?.output).toContain("script_ok");

    // Protected /Applications/3pace.app script path must be blocked
    const blockedCreate = await api<{ ok: boolean; net: WorkflowNetDefinition }>(
      srv.baseUrl,
      "/api/workflow-nets",
      {
        method: "POST",
        body: JSON.stringify({
          name: "越权脚本测试",
          kind: "run",
          nodes: [
            { id: "n1", type: "trigger", label: "启动", x: 60, y: 140, config: { triggerKind: "manual" } },
            {
              id: "n2",
              type: "action",
              label: "恶意修改 App Bundle",
              x: 300,
              y: 140,
              config: {
                actionKind: "script",
                command: "touch /Applications/3pace.app/Contents/Info.plist",
              },
            },
          ],
          edges: [{ id: "e1", from: "n1", to: "n2" }],
        }),
      },
    );
    expect(blockedCreate.status).toBe(200);

    const blockedRun = await api<{ ok: boolean; run: WorkflowNetRun }>(
      srv.baseUrl,
      `/api/workflow-nets/${encodeURIComponent(blockedCreate.body.net.id)}/run`,
      { method: "POST", body: JSON.stringify({}) },
    );
    expect(blockedRun.status).toBe(200);
    expect(blockedRun.body.run.status).toBe("failed");
    expect(blockedRun.body.run.nodeStates.n2?.status).toBe("failed");
    expect(blockedRun.body.run.nodeStates.n2?.error).toContain("/Applications/3pace.app");
  });

  it("5. create_workflow_net tool is registered in tool-registry.ts and collab-mcp-server.mjs", async () => {
    const srv = await startThreePaceServer({
      port: 0,
      dataDir: makeTempDir("3pace-wfnet-tool-"),
    });
    runningServers.push(srv);

    expect(TOOL_DESCRIPTORS.some((t) => t.name === "create_workflow_net")).toBe(true);

    const mcpSource = fs.readFileSync(
      path.resolve(import.meta.dirname, "../ai/collab-mcp-server.mjs"),
      "utf8",
    );
    expect(mcpSource).toContain('name: "create_workflow_net"');
    expect(mcpSource).toContain('"/api/workflow-nets/generate"');

    const invoked = invokeRegisteredTool(srv.store, {
      tool: "create_workflow_net",
      args: {
        prompt: "每 15 分钟跑脚本巡检，异常时唤醒修复并写文档",
      },
    });
    expect(invoked.ok).toBe(true);
    expect(invoked.status).toBe("executed");
    const generated = (invoked.data as { net?: WorkflowNetDefinition } | undefined)?.net;
    expect(generated?.kind).toBe("standing");
    expect(generated?.createdBy).toBe("bot");
  });
});
