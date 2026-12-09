import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { LiveTaskCardPayload, McpServerItem, ProposedWorkflowSpec } from "@3pace/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildCliEngineArgs } from "../ai/stream-exec.ts";
import { dispatchBotToThread } from "../chat-engine.ts";
import { type RunningThreePaceServer, startThreePaceServer } from "../index.ts";
import { CHROME_DEVTOOLS_MCP_PRESET_ID } from "../seed.ts";

const COLLAB_MCP_SERVER_PATH = path.resolve(import.meta.dirname, "../ai/collab-mcp-server.mjs");

function listCollabMcpTools(): Promise<Array<{ name: string; inputSchema?: { properties?: Record<string, unknown> } }>> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [COLLAB_MCP_SERVER_PATH], {
      stdio: ["pipe", "pipe", "pipe"],
      env: { ...process.env, THREEPACE_SERVER_URL: "http://127.0.0.1:1" },
    });
    let buf = "";
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error("collab-mcp-server tools/list timed out"));
    }, 8000);
    child.stdout.on("data", (chunk: Buffer) => {
      buf += chunk.toString("utf8");
      const lines = buf.split("\n");
      buf = lines.pop() ?? "";
      for (const line of lines) {
        if (!line.trim()) continue;
        try {
          const parsed = JSON.parse(line) as {
            id?: number;
            result?: { tools?: Array<{ name: string; inputSchema?: { properties?: Record<string, unknown> } }> };
          };
          if (parsed.id === 1 && Array.isArray(parsed.result?.tools)) {
            clearTimeout(timer);
            child.kill();
            resolve(parsed.result.tools);
            return;
          }
        } catch {
          // ignore
        }
      }
    });
    child.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} })}\n`);
  });
}

describe("v0.6.6 Front-Desk Read-Only + Free Workflow Compiler + Propose/Steer/Stop + Front/Worker Routing", () => {
  let tmpDir: string;
  let srv: RunningThreePaceServer;
  let savedDemoSeed: string | undefined;
  let savedTestMode: string | undefined;

  beforeEach(async () => {
    savedDemoSeed = process.env.THREE_PACE_DEMO_SEED;
    savedTestMode = process.env.THREE_PACE_TEST_MODE;
    process.env.THREE_PACE_TEST_MODE = "1";
    process.env.THREE_PACE_DEMO_SEED = "1";
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "3pace-v066-test-"));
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

  async function api<T = Record<string, unknown>>(
    pathname: string,
    init?: RequestInit,
  ): Promise<{ status: number; body: T }> {
    const res = await fetch(`${srv.baseUrl}${pathname}`, {
      ...init,
      headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) },
    });
    const body = (await res.json()) as T;
    return { status: res.status, body };
  }

  it("1. Discuss Mode hard-blocks POST /api/internal/workflow/compile-and-dispatch with 409 DISCUSS_MODE_DISPATCH_BLOCKED", async () => {
    const groupThreadId = "thr_grp_3pace_dev";
    srv.store.mutate("set_discuss_mode", (snap) => {
      const grp = snap.groups.find((g) => g.threadId === groupThreadId);
      if (grp) grp.workflowTopMode = "discuss";
    });

    const blocked = await api<{ ok: boolean; code?: string; error?: string }>(
      "/api/internal/workflow/compile-and-dispatch",
      {
        method: "POST",
        body: JSON.stringify({
          threadId: groupThreadId,
          botId: "bot_iris",
          mode: "parallel",
          title: "重构前端架构",
          steps: [
            { title: "扫描组件", instruction: "扫描 packages/desktop 组件树" },
            { title: "编写迁移脚本", instruction: "自动化迁移样式" },
          ],
        }),
      },
    );

    expect(blocked.status).toBe(409);
    expect(blocked.body.ok).toBe(false);
    expect(blocked.body.code).toBe("DISCUSS_MODE_DISPATCH_BLOCKED");
    expect(blocked.body.error).toContain("propose_workflow");

    // With forceExecute: true, compile-and-dispatch succeeds
    const forced = await api<{
      ok: boolean;
      taskLineId?: string;
      cardMessageId?: string;
      mode?: string;
      liveTaskCard?: LiveTaskCardPayload;
    }>("/api/workflows/compile-and-dispatch", {
      method: "POST",
      body: JSON.stringify({
        threadId: groupThreadId,
        botId: "bot_iris",
        forceExecute: true,
        triggerAsync: false,
        mode: "pipeline",
        title: "强制开工流水线",
        steps: [
          { title: "调研", instruction: "调研接口", thinkingModules: ["sk_sp_planning"] },
          { title: "审批门禁", instruction: "确认变更", nodeKind: "approval_gate" },
        ],
        notifyOnComplete: { inbox: true, push: false },
      }),
    });

    expect(forced.status).toBe(200);
    expect(forced.body.ok).toBe(true);
    expect(forced.body.taskLineId).toBeTruthy();
    expect(forced.body.cardMessageId).toBeTruthy();
    expect(forced.body.mode).toBe("pipeline");
    expect(forced.body.liveTaskCard?.phase).toBe("running");
    expect(forced.body.liveTaskCard?.approvalRequired).toBe(true);
  });

  it("2. POST /api/internal/workflow/propose creates a proposed card, PATCH edits it, and POST .../start upgrades it in-place to running", async () => {
    const threadId = "thr_grp_3pace_dev";
    const initialSpec: ProposedWorkflowSpec = {
      mode: "parallel",
      title: "双线性能优化方案",
      summary: "先梳理瓶颈再并行修复",
      steps: [
        { title: "分析渲染帧率", role: "Frontend", instruction: "Profile React 渲染耗时", thinkingModules: ["sk_sp_debugging"] },
        { title: "优化接口延迟", role: "Backend", instruction: "检查 SQL 与缓存命中率" },
      ],
      notifyOnComplete: { inbox: true },
    };

    const proposed = await api<{
      ok: boolean;
      taskLineId: string;
      cardMessageId: string;
      liveTaskCard: LiveTaskCardPayload;
    }>("/api/internal/workflow/propose", {
      method: "POST",
      body: JSON.stringify({
        threadId,
        botId: "bot_iris",
        spec: initialSpec,
      }),
    });

    expect(proposed.status).toBe(200);
    expect(proposed.body.ok).toBe(true);
    const { taskLineId, cardMessageId } = proposed.body;
    expect(taskLineId).toBeTruthy();
    expect(cardMessageId).toBeTruthy();
    expect(proposed.body.liveTaskCard.phase).toBe("proposed");
    expect(proposed.body.liveTaskCard.proposedWorkflow?.title).toBe("双线性能优化方案");

    // Verify ZERO worker execution started
    const tlBefore = srv.store.getSnapshot().taskLines.find((t) => t.id === taskLineId);
    expect(tlBefore?.status).toBe("waiting_user");
    expect(tlBefore?.liveTaskCard?.phase).toBe("proposed");

    // PATCH edits the proposed workflow before starting
    const patched = await api<{
      ok: boolean;
      proposedWorkflow: ProposedWorkflowSpec;
      liveTaskCard: LiveTaskCardPayload;
    }>(`/api/workflows/proposed/${taskLineId}`, {
      method: "PATCH",
      body: JSON.stringify({
        title: "三线性能优化方案（已编辑）",
        mode: "self_claim",
        steps: [
          { title: "分析渲染帧率", instruction: "Profile React" },
          { title: "优化接口延迟", instruction: "检查 SQL" },
          { title: "回归压测", instruction: "执行基准测试", nodeKind: "script" },
        ],
        notifyOnComplete: { inbox: true, push: true },
      }),
    });

    expect(patched.status).toBe(200);
    expect(patched.body.ok).toBe(true);
    expect(patched.body.proposedWorkflow.title).toBe("三线性能优化方案（已编辑）");
    expect(patched.body.proposedWorkflow.mode).toBe("self_claim");
    expect(patched.body.proposedWorkflow.steps).toHaveLength(3);
    expect(patched.body.liveTaskCard.phase).toBe("proposed");

    // POST .../start upgrades the SAME card in-place from proposed -> running
    const started = await api<{
      ok: boolean;
      taskLineId: string;
      cardMessageId: string;
      mode: string;
      liveTaskCard: LiveTaskCardPayload;
    }>(`/api/workflows/proposed/${taskLineId}/start`, {
      method: "POST",
      body: JSON.stringify({ triggerAsync: false }),
    });

    expect(started.status).toBe(200);
    expect(started.body.ok).toBe(true);
    expect(started.body.taskLineId).toBe(taskLineId);
    expect(started.body.cardMessageId).toBe(cardMessageId); // Upgraded in-place!
    expect(started.body.mode).toBe("self_claim");
    expect(started.body.liveTaskCard.phase).toBe("running");

    const msgs = srv.store.getSnapshot().messagesByThread[threadId] ?? [];
    const matchingCards = msgs.filter((m) => m.liveTaskCard?.taskLineId === taskLineId);
    expect(matchingCards).toHaveLength(1);
    expect(matchingCards[0]!.id).toBe(cardMessageId);
    expect(matchingCards[0]!.liveTaskCard?.phase).toBe("running");
  });

  it("3. POST /api/internal/workflow/steer appends steps & mirrors to liveTaskCard, and /stop cancels cleanly", async () => {
    const threadId = "thr_grp_3pace_dev";
    const dispatched = await api<{
      ok: boolean;
      taskLineId: string;
      cardMessageId: string;
    }>("/api/internal/workflow/compile-and-dispatch", {
      method: "POST",
      body: JSON.stringify({
        threadId,
        botId: "bot_iris",
        triggerAsync: false,
        mode: "solo",
        title: "实时可纠偏任务",
        steps: [{ title: "初始步骤", instruction: "先跑一次全量检查" }],
      }),
    });

    expect(dispatched.status).toBe(200);
    const taskLineId = dispatched.body.taskLineId;

    const steered = await api<{
      ok: boolean;
      steered: boolean;
      taskLineId: string;
      addedStepsCount: number;
      liveTaskCard: LiveTaskCardPayload;
    }>("/api/internal/workflow/steer", {
      method: "POST",
      body: JSON.stringify({
        threadId,
        taskLineId,
        instruction: "顺便检查内存泄漏指标并补充单测",
        addSteps: [
          { title: "检查内存泄漏", instruction: "采集 heap snapshot" },
          { title: "补充回归单测", instruction: "补齐 vitest 用例" },
        ],
      }),
    });

    expect(steered.status).toBe(200);
    expect(steered.body.ok).toBe(true);
    expect(steered.body.steered).toBe(true);
    expect(steered.body.addedStepsCount).toBe(2);
    expect(steered.body.liveTaskCard.steps?.length).toBe(3);

    const tlAfterSteer = srv.store.getSnapshot().taskLines.find((t) => t.id === taskLineId);
    expect(tlAfterSteer?.steps.length).toBe(3);
    expect(tlAfterSteer?.steps[1]?.title).toBe("检查内存泄漏");

    // Stop the workflow cleanly
    const stopped = await api<{ ok: boolean; stopped: boolean; taskLineId: string }>(
      "/api/internal/workflow/stop",
      {
        method: "POST",
        body: JSON.stringify({ threadId, taskLineId }),
      },
    );

    expect(stopped.status).toBe(200);
    expect(stopped.body.ok).toBe(true);
    expect(stopped.body.stopped).toBe(true);

    const tlAfterStop = srv.store.getSnapshot().taskLines.find((t) => t.id === taskLineId);
    expect(tlAfterStop?.status).toBe("failed");
    expect(tlAfterStop?.completedAt).toBeTruthy();
  });

  it("4. dispatchBotToThread and coordinate-bots support target='front' vs target='worker'", async () => {
    const frontRoles: Array<{ sessionRole?: string; readOnly?: boolean }> = [];
    const workerRoles: Array<{ sessionRole?: string; readOnly?: boolean }> = [];

    // 4a. dispatchBotToThread with target: "front" routes directly to front session with readOnly: true
    const frontRes = dispatchBotToThread(srv.store, {
      fromBotId: "bot_iris",
      targetGroupId: "grp_3pace_dev",
      text: "@Alex 快速确认一下这个方案的产品口径",
      target: "front",
      customRunner: async (ctx) => {
        frontRoles.push({ sessionRole: ctx.sessionRole, readOnly: ctx.readOnly });
        return "前台已快速确认：采用方案 A。";
      },
    });
    expect(frontRes.ok).toBe(true);
    expect(frontRes.target).toBe("front");

    // 4b. dispatchBotToThread with target: "worker" routes to worker session
    const workerRes = dispatchBotToThread(srv.store, {
      fromBotId: "bot_iris",
      targetGroupId: "grp_3pace_dev",
      text: "@Alex 执行完整设计稿导出并更新文档",
      target: "worker",
      customRunner: async (ctx) => {
        workerRoles.push({ sessionRole: ctx.sessionRole, readOnly: ctx.readOnly });
        return "后台 Worker 已完成执行。";
      },
    });
    expect(workerRes.ok).toBe(true);
    expect(workerRes.target).toBe("worker");

    // Wait briefly for async customRunners to finish
    await new Promise((r) => setTimeout(r, 150));
    expect(frontRoles.length).toBeGreaterThanOrEqual(1);
    expect(frontRoles[0]?.sessionRole).toBe("front");
    expect(frontRoles[0]?.readOnly).toBe(true);

    expect(workerRoles.length).toBeGreaterThanOrEqual(1);
    expect(workerRoles[0]?.sessionRole).toBe("worker");

    // 4c. POST /api/internal/collab/coordinate-bots supports target: "front" | "worker"
    const coordFront = await api<{
      ok: boolean;
      target?: string;
      receipts: Array<{ toBotId: string; target?: string }>;
    }>("/api/internal/collab/coordinate-bots", {
      method: "POST",
      body: JSON.stringify({
        parentThreadId: "thr_grp_3pace_dev",
        fromBotId: "bot_iris",
        botIds: ["bot_alex"],
        message: "快速咨询一下文案规范",
        target: "front",
        triggerAsync: false,
      }),
    });
    expect(coordFront.status).toBe(200);
    expect(coordFront.body.ok).toBe(true);
    expect(coordFront.body.target).toBe("front");
    expect(coordFront.body.receipts[0]?.target).toBe("front");
  });

  it("5. Hard Front-Desk CLI lockdown + collab-mcp-server exposes 4 new workflow tools + chrome-devtools-mcp preset", async () => {
    // 5a. Hard Front-Desk tool lockdown on Claude, Codex, and AGY
    const claudeFrontArgs = buildCliEngineArgs("claude", "hello", {
      sessionRole: "front",
      autoApprove: true,
    });
    expect(claudeFrontArgs).toContain("--disallowedTools");
    expect(claudeFrontArgs).toContain("Edit,Write,NotebookEdit,Bash");
    expect(claudeFrontArgs).toContain("plan");

    const codexFrontArgs = buildCliEngineArgs("codex", "hello", {
      sessionRole: "front",
      autoApprove: true,
      codexConfigOverrides: ['mcp_servers.threepace_collab.command="node"'],
    });
    expect(codexFrontArgs).toContain("--sandbox");
    expect(codexFrontArgs).toContain("read-only");
    expect(codexFrontArgs).not.toContain("--dangerously-bypass-approvals-and-sandbox");
    expect(codexFrontArgs).toContain('mcp_servers.threepace_collab.command="node"');

    const agyFrontArgs = buildCliEngineArgs("antigravity-acp", "hello", {
      sessionRole: "front",
      autoApprove: true,
    });
    expect(agyFrontArgs).toContain("--mode");
    expect(agyFrontArgs).toContain("plan");
    expect(agyFrontArgs).toContain("--sandbox");

    // 5b. MCP tools exposed via collab-mcp-server.mjs
    const tools = await listCollabMcpTools();
    const names = new Set(tools.map((t) => t.name));
    expect(names.has("compile_and_dispatch_workflow")).toBe(true);
    expect(names.has("propose_workflow")).toBe(true);
    expect(names.has("steer_workflow")).toBe(true);
    expect(names.has("stop_workflow")).toBe(true);
    const coordTool = tools.find((t) => t.name === "coordinate_bots");
    expect(coordTool?.inputSchema?.properties?.target).toBeTruthy();

    // 5c. Built-in chrome-devtools-mcp preset is present & toggleable
    const preset = srv.store
      .getSnapshot()
      .mcpServers.find((m: McpServerItem) => m.id === CHROME_DEVTOOLS_MCP_PRESET_ID);
    expect(preset).toBeTruthy();
    expect(preset?.name).toBe("chrome-devtools");
    expect(preset?.commandOrUrl).toContain("chrome-devtools-mcp@latest");
    expect(preset?.builtInPreset).toBe(true);
    expect(preset?.enabled).toBe(false);

    const toggled = await api<{ ok: boolean; mcpServer: McpServerItem }>(
      `/api/mcp-servers/${CHROME_DEVTOOLS_MCP_PRESET_ID}`,
      {
        method: "PATCH",
        body: JSON.stringify({ enabled: true }),
      },
    );
    expect(toggled.status).toBe(200);
    expect(toggled.body.ok).toBe(true);
    expect(toggled.body.mcpServer.enabled).toBe(true);
  });
});
