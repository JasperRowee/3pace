import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { ActionCardPayload, AssignmentItem, CoreWorkflowRhythm, EngineAccountStatus, Message, ModelTierRoutingConfig } from "@3pace/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { resolveModelForTier, resolveTopModelsForTier } from "./ai/aa-sync.ts";
import { buildSystemContext, parseStructuredWorkflowPlan, prepareCollabMcpBridge, resolveBotAutoApprove } from "./ai/runner.ts";
import { buildCliEngineArgs } from "./ai/stream-exec.ts";
import { postThreadMessage, resolveActionCard } from "./chat-engine.ts";
import { type RunningThreePaceServer, startThreePaceServer } from "./index.ts";
import { approveLiveTaskCard, listAssignments, notifyAssignmentOutcome, spawnWorkers } from "./runtime/assignments.ts";
import { probeMacPermissions } from "./system-permissions.ts";

describe("3-Primitive Chorus3 Collaboration & Workflow Core", () => {
  let tmpDir: string;
  let srv: RunningThreePaceServer;
  let savedDemoSeed: string | undefined;
  let savedTestMode: string | undefined;

  beforeEach(async () => {
    savedDemoSeed = process.env.THREE_PACE_DEMO_SEED;
    savedTestMode = process.env.THREE_PACE_TEST_MODE;
    process.env.THREE_PACE_TEST_MODE = "1";
    process.env.THREE_PACE_DEMO_SEED = "1";
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "3pace-collab-test-"));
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

  it("1. GET /api/internal/collab/bots and /rooms list fixed teammates and group rooms", async () => {
    const botsRes = await api<{
      ok: boolean;
      bots: Array<{ id: string; name: string; role: string; engine: string; model: string; busy: boolean; turnPhase: string; dmThreadId: string }>;
    }>("/api/internal/collab/bots");
    expect(botsRes.status).toBe(200);
    expect(botsRes.body.ok).toBe(true);
    expect(botsRes.body.bots.length).toBeGreaterThanOrEqual(2);
    expect(botsRes.body.bots[0]).toMatchObject({
      id: expect.any(String),
      name: expect.any(String),
      role: expect.any(String),
      engine: expect.any(String),
      model: expect.any(String),
      busy: expect.any(Boolean),
      turnPhase: expect.any(String),
      dmThreadId: expect.any(String),
    });

    const roomsRes = await api<{
      ok: boolean;
      rooms: Array<{ id: string; name: string; threadId: string; memberBotIds: string[]; memberNames: string[] }>;
    }>("/api/internal/collab/rooms");
    expect(roomsRes.status).toBe(200);
    expect(roomsRes.body.ok).toBe(true);
    expect(roomsRes.body.rooms.length).toBeGreaterThanOrEqual(1);
    expect(roomsRes.body.rooms[0]).toMatchObject({
      id: expect.any(String),
      name: expect.any(String),
      threadId: expect.any(String),
      memberBotIds: expect.any(Array),
      memberNames: expect.any(Array),
    });
  });

  it("2. POST /api/internal/collab/coordinate records persistent assignments, prevents self-assignment, and supports GET /assignments + notifyAssignmentOutcome", async () => {
    const snap = srv.store.getSnapshot();
    const group = snap.groups[0]!;
    const leadBot = snap.bots[0]!;
    const peerBot = snap.bots.find((b) => b.id !== leadBot.id)!;

    // Self-only assignment is rejected cleanly
    const selfOnly = await api<{ ok: boolean; skippedSelf: boolean; receipts: unknown[] }>(
      "/api/internal/collab/coordinate",
      {
        method: "POST",
        body: JSON.stringify({
          parentThreadId: group.threadId,
          fromBotId: leadBot.id,
          botIds: [leadBot.id],
          message: "Self task should be skipped",
        }),
      },
    );
    expect(selfOnly.status).toBe(400);
    expect(selfOnly.body.ok).toBe(false);
    expect(selfOnly.body.skippedSelf).toBe(true);
    expect(selfOnly.body.receipts).toHaveLength(0);

    // Mixed list: skips self, resolves peer by case-insensitive name, persists assignment
    const coord = await api<{
      ok: boolean;
      batchId: string;
      skippedSelf: boolean;
      receipts: Array<{ id: string; toBotId: string; toBotName: string; targetThreadId: string; status: string }>;
    }>("/api/internal/collab/coordinate", {
      method: "POST",
      body: JSON.stringify({
        parentThreadId: group.threadId,
        fromBotId: leadBot.id,
        botIds: [leadBot.name, peerBot.name.toLowerCase()],
        message: "请审查核心接口并输出风险清单",
      }),
    });
    expect(coord.status).toBe(200);
    expect(coord.body.ok).toBe(true);
    expect(coord.body.skippedSelf).toBe(true);
    expect(coord.body.receipts).toHaveLength(1);
    const receipt = coord.body.receipts[0]!;
    expect(receipt.toBotId).toBe(peerBot.id);
    expect(receipt.toBotName).toBe(peerBot.name);
    expect(receipt.status).toBe("running");

    // Persisted in dataDir/assignments.json and readable via GET /api/internal/collab/assignments
    expect(fs.existsSync(path.join(tmpDir, "assignments.json"))).toBe(true);
    const listRes = await api<{ ok: boolean; assignments: AssignmentItem[] }>(
      `/api/internal/collab/assignments?parentThreadId=${encodeURIComponent(group.threadId)}`,
    );
    expect(listRes.status).toBe(200);
    expect(listRes.body.ok).toBe(true);
    expect(listRes.body.assignments.some((a) => a.id === receipt.id)).toBe(true);

    // notifyAssignmentOutcome updates status -> done with summary and prepares auto-resume prompt
    const outcome = notifyAssignmentOutcome(srv.store, {
      targetThreadId: receipt.targetThreadId,
      botId: peerBot.id,
      status: "done",
      summary: "已完成接口审查，发现 0 个高危缺陷。",
    });
    expect(outcome.ok).toBe(true);
    expect(outcome.updated).toHaveLength(1);
    expect(outcome.updated[0]!.status).toBe("done");
    expect(outcome.updated[0]!.resultSummary).toContain("0 个高危缺陷");
    expect(outcome.updated[0]!.completedAt).toBeTypeOf("number");
    expect(outcome.resumePrompt).toContain(peerBot.name);

    const persisted = listAssignments(tmpDir, { id: receipt.id });
    expect(persisted).toHaveLength(1);
    expect(persisted[0]!.status).toBe("done");
  });

  it("3. POST /api/internal/collab/propose-plan + resolveActionCard approves execution_plan WITHOUT inserting a fake user message", async () => {
    const snap = srv.store.getSnapshot();
    const group = snap.groups[0]!;
    const leadBot = snap.bots[0]!;
    const beforeMessages = [...(snap.messagesByThread[group.threadId] ?? [])];
    const beforeUserCount = beforeMessages.filter((m) => m.role === "user").length;

    const proposed = await api<{
      ok: boolean;
      actionCard: ActionCardPayload;
      message: Message;
    }>("/api/internal/collab/propose-plan", {
      method: "POST",
      body: JSON.stringify({
        threadId: group.threadId,
        botId: leadBot.id,
        title: "重构协同派单内核",
        summary: "拆分为 3 个原子步骤并委派固定队友并行实现",
        steps: ["更新共享模型", "实现持久化账本", "挂载 MCP 协作桥"],
        dispatches: [{ botName: snap.bots[1]!.name, model: snap.bots[1]!.model, task: "补全单元测试" }],
      }),
    });

    expect(proposed.status).toBe(200);
    expect(proposed.body.ok).toBe(true);
    expect(proposed.body.actionCard.kind).toBe("execution_plan");
    expect(proposed.body.actionCard.status).toBe("pending");
    expect(proposed.body.actionCard.planSteps).toEqual(["更新共享模型", "实现持久化账本", "挂载 MCP 协作桥"]);
    expect(proposed.body.actionCard.planDispatches).toHaveLength(1);

    const msgCountBeforeApprove = (srv.store.getSnapshot().messagesByThread[group.threadId] ?? []).length;

    // Approve via resolveActionCard ("approved_session") -> silent resume, NO fake user message!
    const resolved = resolveActionCard(srv.store, proposed.body.actionCard.id, "approved_session");
    expect(resolved.ok).toBe(true);
    expect(resolved.actionCard.status).toBe("approved_session");
    expect(resolved.continuationMessage).toBeNull();
    expect("silentResumeTriggered" in resolved && resolved.silentResumeTriggered).toBe(true);
    expect("resumeInstruction" in resolved && resolved.resumeInstruction).toContain("执行方案已获用户确认开工");

    const afterMessages = srv.store.getSnapshot().messagesByThread[group.threadId] ?? [];
    const afterUserCount = afterMessages.filter((m) => m.role === "user").length;
    expect(afterUserCount).toBe(beforeUserCount);
    expect(afterMessages.length).toBe(msgCountBeforeApprove);
  });

  it("4. Orthogonal requirePlanApproval via PATCH /api/groups/:groupId & /api/workflows/:id + system prompt & MCP args", async () => {
    const snap = srv.store.getSnapshot();
    const group = snap.groups[0]!;
    const leadBot = snap.bots[0]!;

    // Update requirePlanApproval on group
    const patchGrp = await api<{ ok: boolean; group: { requirePlanApproval?: boolean } }>(
      `/api/groups/${group.id}`,
      {
        method: "PATCH",
        body: JSON.stringify({ requirePlanApproval: true }),
      },
    );
    expect(patchGrp.status).toBe(200);
    expect(patchGrp.body.group.requirePlanApproval).toBe(true);

    // Save a workflow then patch requirePlanApproval via PATCH /api/workflows/:id
    await api("/api/workflows", {
      method: "POST",
      body: JSON.stringify({
        workflows: [
          {
            id: "wf_plan_gate",
            name: "发布前评审流",
            groupId: group.id,
            steps: [{ id: "st_1", title: "规划", botId: leadBot.id, instruction: "制定方案" }],
          },
        ],
      }),
    });
    const patchWf = await api<{ ok: boolean; workflow: { id: string; requirePlanApproval?: boolean } }>(
      "/api/workflows/wf_plan_gate",
      {
        method: "PATCH",
        body: JSON.stringify({ requirePlanApproval: true }),
      },
    );
    expect(patchWf.status).toBe(200);
    expect(patchWf.body.workflow.requirePlanApproval).toBe(true);

    // Verify buildSystemContext injects both MCP collaboration protocol and Plan Approval Gate
    const sysCtx = buildSystemContext(srv.store.getSnapshot(), group.threadId, leadBot, true, null, srv.store);
    expect(sysCtx).toContain("coordinate_bots");
    expect(sysCtx).toContain("propose_execution_plan");
    expect(sysCtx).toContain("requirePlanApproval: true");

    // Verify prepareCollabMcpBridge generates Claude --mcp-config and Codex -c overrides
    const bridge = prepareCollabMcpBridge(tmpDir, group.threadId, leadBot.id);
    expect(bridge.claudeMcpConfigPath).toBeTruthy();
    expect(fs.existsSync(bridge.claudeMcpConfigPath!)).toBe(true);
    expect(bridge.codexConfigOverrides.some((s) => s.startsWith("mcp_servers.threepace_collab.command="))).toBe(true);

    const claudeArgs = buildCliEngineArgs("claude", "hello", {
      claudeMcpConfigPath: bridge.claudeMcpConfigPath,
    });
    expect(claudeArgs).toContain("--mcp-config");
    expect(claudeArgs).toContain(bridge.claudeMcpConfigPath);

    const codexArgs = buildCliEngineArgs("codex", "hello", {
      codexConfigOverrides: bridge.codexConfigOverrides,
    });
    expect(codexArgs).toContain("-c");
    expect(codexArgs.some((a) => a.includes("mcp_servers.threepace_collab"))).toBe(true);
  });

  it("5. collab-mcp-server.mjs handles JSON-RPC 2.0 initialize, tools/list, and tools/call (list_bots)", async () => {
    const mcpPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "ai/collab-mcp-server.mjs");
    expect(fs.existsSync(mcpPath)).toBe(true);

    const child = spawn(process.execPath, [mcpPath], {
      env: {
        ...process.env,
        THREEPACE_SERVER_URL: srv.baseUrl,
        THREEPACE_THREAD_ID: srv.store.getSnapshot().groups[0]!.threadId,
        THREEPACE_BOT_ID: srv.store.getSnapshot().bots[0]!.id,
      },
      stdio: ["pipe", "pipe", "pipe"],
    });

    const responses: Array<Record<string, unknown>> = [];
    let buf = "";
    const waitForResponses = (count: number) =>
      new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`Timed out waiting for ${count} MCP responses`)), 5000);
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

    const donePromise = waitForResponses(3);
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} })}\n`);
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} })}\n`);
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "list_bots", arguments: {} } })}\n`);

    await donePromise;
    child.kill("SIGTERM");

    const initRes = responses.find((r) => r.id === 1) as { result?: { serverInfo?: { name?: string } } };
    expect(initRes?.result?.serverInfo?.name).toBe("threepace-collab");

    const listToolsRes = responses.find((r) => r.id === 2) as { result?: { tools?: Array<{ name: string }> } };
    const toolNames = (listToolsRes?.result?.tools ?? []).map((t) => t.name);
    expect(toolNames).toEqual([
      "list_bots",
      "list_rooms",
      "coordinate_bots",
      "assignment_status",
      "post_to_room",
      "propose_execution_plan",
      "spawn_workers",
      "im_read_messages",
      "schedule_wakeup",
      "save_memory",
      "start_interview_card",
      "commit_design_spec",
      "create_workflow_net",
      "run_workflow_net",
      "list_workflow_nets",
      "update_workflow_net",
      "delete_workflow_net",
      "run_ephemeral_workflow",
      "dispatch_parallel_tasks",
      "start_blind_review",
      "start_task_loop",
      "contact_member",
      "manage_heartbeat",
      "browser_status",
      "browser_navigate",
      "browser_screenshot",
      "browser_action",
      "browser_fill_credential",
      "miniapp_read_page",
      "miniapp_action",
      "workflow_progress",
      "upsert_script_routine",
      "register_script_routine",
      "list_script_routines",
      "read_skill",
      "upsert_skill",
      "macos_ui_tree",
      "assistant_watchlist_read",
      "assistant_watchlist_upsert",
      "macos_ui_action",
      "macos_jxa_run",
      "render_pdf_template",
      "import_local_files_to_docs",
      "list_docs",
      "read_doc",
      "create_doc",
      "propose_file_ops",
      "update_doc",
      "doc_apply_ops",
      "sheet_apply_ops",
      "board_apply_ops",
      "slide_apply_ops",
      "design_apply_ops",
      "media_read_project",
      "media_apply_ops",
      "send_notifier_message",
      "search_emails",
      "push_inbox_item",
      "upload_local_file_to_docs",
      "compile_and_dispatch_workflow",
      "propose_workflow",
      "steer_workflow",
      "stop_workflow",
      "create_language_pack",
      "request_login_card",
    ]);

    const callRes = responses.find((r) => r.id === 3) as { result?: { content?: Array<{ text: string }> } };
    const parsedPayload = JSON.parse(callRes?.result?.content?.[0]?.text ?? "{}") as { ok?: boolean; bots?: unknown[] };
    expect(parsedPayload.ok).toBe(true);
    expect(Array.isArray(parsedPayload.bots)).toBe(true);
    expect(parsedPayload.bots!.length).toBeGreaterThanOrEqual(2);
  });

  it("6. POST /api/internal/collab/spawn-workers keeps snap.bots clean, attaches SubagentRuns to TaskLine, and persists worker assignments", async () => {
    const snapBefore = srv.store.getSnapshot();
    const group = snapBefore.groups[0]!;
    const leadBot = snapBefore.bots[0]!;
    const initialBotIds = snapBefore.bots.map((b) => b.id);

    // System context instructs fixed teammates to default to spawn_workers for heavy execution
    const sysCtx = buildSystemContext(snapBefore, group.threadId, leadBot, true, null, srv.store);
    expect(sysCtx).toContain("spawn_workers");

    const spawnRes = await api<{
      ok: boolean;
      batchId: string;
      taskLineId: string;
      workers: Array<{ id: string; role: string; engine: string; model: string; status: string; workerSessionId?: string }>;
    }>("/api/internal/collab/spawn-workers", {
      method: "POST",
      body: JSON.stringify({
        parentThreadId: group.threadId,
        fromBotId: leadBot.id,
        workers: [
          {
            role: "Backend Engineer",
            engine: "codex",
            model: "gpt-5.4",
            task: "实现幂等校验并补充单元测试",
            resumeSessionId: "sess_prev_backend_01",
          },
          {
            role: "Code Reviewer",
            engine: "claude",
            model: "claude-sonnet-4-6",
            task: "审查并发边界条件与错误回退逻辑",
          },
        ],
      }),
    });

    expect(spawnRes.status).toBe(200);
    expect(spawnRes.body.ok).toBe(true);
    expect(spawnRes.body.batchId).toBeTruthy();
    expect(spawnRes.body.taskLineId).toBeTruthy();
    expect(spawnRes.body.workers).toHaveLength(2);
    expect(spawnRes.body.workers[0]).toMatchObject({
      role: "Backend Engineer",
      engine: "codex",
      model: "gpt-5.4",
      status: "running",
      workerSessionId: "sess_prev_backend_01",
    });

    // Zero snap.bots pollution!
    const snapAfter = srv.store.getSnapshot();
    expect(snapAfter.bots.map((b) => b.id)).toEqual(initialBotIds);

    // SubagentRun entries attached to parent thread's TaskLine
    const tl = snapAfter.taskLines.find((t) => t.id === spawnRes.body.taskLineId);
    expect(tl).toBeDefined();
    expect(tl!.threadId).toBe(group.threadId);
    const spawnedSub0 = tl!.subagents.find((s) => s.id === spawnRes.body.workers[0]!.id);
    const spawnedSub1 = tl!.subagents.find((s) => s.id === spawnRes.body.workers[1]!.id);
    expect(spawnedSub0).toMatchObject({
      id: spawnRes.body.workers[0]!.id,
      role: "Backend Engineer",
      status: "running",
    });
    expect(spawnedSub1).toMatchObject({
      id: spawnRes.body.workers[1]!.id,
      role: "Code Reviewer",
      status: "running",
    });

    // Persisted in assignments.json with worker metadata
    const persisted = listAssignments(tmpDir, { parentThreadId: group.threadId });
    const workerRecords = persisted.filter((a) => a.isWorker);
    expect(workerRecords).toHaveLength(2);
    expect(workerRecords[0]).toMatchObject({
      isWorker: true,
      workerRole: "Backend Engineer",
      workerEngine: "codex",
      workerModel: "gpt-5.4",
      workerSessionId: "sess_prev_backend_01",
    });
  });

  it("7. Model Lab Arena supports per-candidate multi-select skillIds + rhythmId + token/cost metrics + persistent GET/DELETE /api/model-lab/runs", async () => {
    const snap = srv.store.getSnapshot();
    const skillIds = (snap.skills ?? []).slice(0, 2).map((s) => s.id);
    const rhythm = (snap.coreWorkflows ?? [])[0];
    expect(skillIds.length).toBeGreaterThanOrEqual(1);
    expect(rhythm).toBeDefined();

    const arenaRes = await api<{
      ok: boolean;
      runId: string;
      results: Array<{
        id: string;
        model: string;
        skillNames: string[];
        rhythmName?: string | null;
        durationMs: number;
        inputTokens: number;
        outputTokens: number;
        totalTokens: number;
        estimatedCostUsd: number;
        metricsEstimated: boolean;
        output: string;
        ok: boolean;
      }>;
      judgeResults?: Array<{ ok: boolean; scores: Array<{ candidateId: string; score: number }> }>;
    }>("/api/model-lab/arena", {
      method: "POST",
      body: JSON.stringify({
        prompt: "请设计一个高并发幂等入账接口并给出关键代码。",
        domain: "backend",
        candidates: [
          {
            id: "slot_a",
            engine: "claude",
            model: "claude-sonnet-4-6",
            label: "Claude Sonnet 4.6",
            skillIds,
            rhythmId: rhythm!.id,
          },
          {
            id: "slot_b",
            engine: "claude",
            model: "claude-sonnet-4-6",
            label: "Claude Sonnet 4.6",
            skillIds: [],
            rhythmId: null,
          },
        ],
        judges: [
          {
            id: "judge_1",
            engine: "codex",
            model: "gpt-5.4",
            label: "GPT-5.4",
          },
        ],
      }),
    });

    expect(arenaRes.status).toBe(200);
    expect(arenaRes.body.ok).toBe(true);
    expect(arenaRes.body.runId).toBeTruthy();
    expect(arenaRes.body.results).toHaveLength(2);

    const candA = arenaRes.body.results.find((r) => r.id === "slot_a")!;
    const candB = arenaRes.body.results.find((r) => r.id === "slot_b")!;
    expect(candA.ok).toBe(true);
    expect(candA.skillNames.length).toBe(skillIds.length);
    expect(candA.rhythmName).toBe(rhythm!.name);
    expect(candA.inputTokens).toBeGreaterThan(0);
    expect(candA.outputTokens).toBeGreaterThan(0);
    expect(candA.totalTokens).toBe(candA.inputTokens + candA.outputTokens);
    expect(candA.estimatedCostUsd).toBeGreaterThan(0);
    expect(candA.metricsEstimated).toBe(true);

    expect(candB.skillNames).toEqual([]);
    expect(candB.rhythmName).toBeNull();
    expect(candA.inputTokens).toBeGreaterThan(candB.inputTokens);

    // Persisted in <dataDir>/model-lab-runs.json and readable via GET /api/model-lab/runs
    expect(fs.existsSync(path.join(tmpDir, "model-lab-runs.json"))).toBe(true);
    const listRuns = await api<{
      ok: boolean;
      runs: Array<{ id: string; prompt: string; bestScore?: number | null; results: unknown[] }>;
    }>("/api/model-lab/runs");
    expect(listRuns.status).toBe(200);
    expect(listRuns.body.ok).toBe(true);
    expect(listRuns.body.runs.some((r) => r.id === arenaRes.body.runId)).toBe(true);
    const saved = listRuns.body.runs.find((r) => r.id === arenaRes.body.runId)!;
    expect(saved.results).toHaveLength(2);
    expect(typeof saved.bestScore).toBe("number");

    // DELETE /api/model-lab/runs/:id removes the saved run
    const delRes = await api<{ ok: boolean; id: string }>(
      `/api/model-lab/runs/${encodeURIComponent(arenaRes.body.runId)}`,
      { method: "DELETE" },
    );
    expect(delRes.status).toBe(200);
    expect(delRes.body.ok).toBe(true);

    const listAfterDel = await api<{ ok: boolean; runs: Array<{ id: string }> }>("/api/model-lab/runs");
    expect(listAfterDel.body.runs.some((r) => r.id === arenaRes.body.runId)).toBe(false);
  });

  it("8. Live Task Card Hard Approval Gate, cross-contamination isolation, file:// link stripping, PATCH/approve/cancel/rewrite-prompt, and group workflowMode/specEnabled/activeSkillIds", async () => {
    const snap = srv.store.getSnapshot();
    const group = snap.groups[0]!;
    const botA = snap.bots[0]!;
    const botB = snap.bots.find((b) => b.id !== botA.id)!;
    const skillIds = (snap.skills ?? []).slice(0, 1).map((s) => s.id);

    // Patch group with workflowMode, specEnabled, activeSkillIds, requirePlanApproval
    const patchGrp = await api<{
      ok: boolean;
      group: { workflowMode?: string; specEnabled?: boolean; activeSkillIds?: string[]; requirePlanApproval?: boolean };
    }>(`/api/groups/${group.id}`, {
      method: "PATCH",
      body: JSON.stringify({
        workflowMode: "self_claim",
        specEnabled: true,
        activeSkillIds: skillIds,
        requirePlanApproval: true,
      }),
    });
    expect(patchGrp.status).toBe(200);
    expect(patchGrp.body.group.workflowMode).toBe("self_claim");
    expect(patchGrp.body.group.specEnabled).toBe(true);
    expect(patchGrp.body.group.activeSkillIds).toEqual(skillIds);

    // System context reflects workflowMode, specEnabled, activeSkillIds
    const sysCtx = buildSystemContext(srv.store.getSnapshot(), group.threadId, botA, true, null, srv.store);
    expect(sysCtx).toContain("self_claim");
    expect(sysCtx).toContain("specEnabled: true");
    expect(sysCtx).toContain("activeSkillIds");

    // Hard Approval Gate: spawn_workers pauses in awaiting_approval without spawning workers
    const gatedSpawn = await api<{
      ok: boolean;
      awaitingApproval?: boolean;
      taskLineId: string;
      liveTaskCard?: {
        taskLineId: string;
        mode: string;
        phase: string;
        approvalRequired: boolean;
        claimPool?: { tasks: Array<{ title: string; status: string }>; workers: Array<{ role: string; status: string }> };
      };
    }>("/api/internal/collab/spawn-workers", {
      method: "POST",
      body: JSON.stringify({
        parentThreadId: group.threadId,
        fromBotId: botA.id,
        mode: "self_claim",
        title: "重构任务池",
        claimTasks: [
          { title: "实现路由", prompt: "补齐 [routes-ext.ts](file:///Users/sen/Code/3pace/routes-ext.ts) 接口" },
          { title: "补齐单测", prompt: "增加自领池单元测试" },
        ],
        workers: [
          { role: "Worker-1", engine: "codex", model: "gpt-5.4", effortLevel: "high", task: "" },
          { role: "Worker-2", engine: "claude", model: "claude-sonnet-4-6", effortLevel: "medium", task: "" },
        ],
      }),
    });
    expect(gatedSpawn.status).toBe(200);
    expect(gatedSpawn.body.ok).toBe(true);
    expect(gatedSpawn.body.awaitingApproval).toBe(true);
    expect(gatedSpawn.body.liveTaskCard?.phase).toBe("awaiting_approval");
    expect(gatedSpawn.body.liveTaskCard?.approvalRequired).toBe(true);
    expect(gatedSpawn.body.liveTaskCard?.claimPool?.tasks).toHaveLength(2);

    const taskLineIdA = gatedSpawn.body.taskLineId;
    const msgsAfterGate = srv.store.getSnapshot().messagesByThread[group.threadId] ?? [];
    const cardMsgsA = msgsAfterGate.filter((m) => m.kind === "task_card" && m.liveTaskCard?.taskLineId === taskLineIdA);
    expect(cardMsgsA).toHaveLength(1);

    // Cross-contamination fix: botB spawning workers in the same thread MUST NOT hijack botA's TaskLine
    const spawnB = await api<{ ok: boolean; taskLineId: string }>("/api/internal/collab/spawn-workers", {
      method: "POST",
      body: JSON.stringify({
        parentThreadId: group.threadId,
        fromBotId: botB.id,
        approved: true,
        mode: "parallel",
        workers: [
          {
            role: "Audit Worker",
            engine: "claude",
            model: "claude-sonnet-4-6",
            task: "检查 [models.ts](file:///Users/sen/Code/3pace/models.ts) 类型定义",
          },
        ],
      }),
    });
    expect(spawnB.status).toBe(200);
    expect(spawnB.body.taskLineId).not.toBe(taskLineIdA);

    // Markdown file:// link stripped in SubagentRun & LiveTaskWorkerSlot summary
    const tlB = srv.store.getSnapshot().taskLines.find((t) => t.id === spawnB.body.taskLineId)!;
    expect(tlB.leadBotId).toBe(botB.id);
    expect(tlB.subagents[0]!.summary).toContain("models.ts");
    expect(tlB.subagents[0]!.summary).not.toContain("file://");
    expect(tlB.liveTaskCard?.workers?.[0]?.summary).not.toContain("file://");

    // PATCH /api/task-cards/:taskLineId updates title & specEnabled in both TaskLine and chat message
    const patched = await api<{ ok: boolean; liveTaskCard: { title: string; specEnabled: boolean } }>(
      `/api/task-cards/${taskLineIdA}`,
      {
        method: "PATCH",
        body: JSON.stringify({ title: "重构任务池（已修订）", specEnabled: false }),
      },
    );
    expect(patched.status).toBe(200);
    expect(patched.body.liveTaskCard.title).toBe("重构任务池（已修订）");
    expect(patched.body.liveTaskCard.specEnabled).toBe(false);

    // POST /api/task-cards/:taskLineId/rewrite-prompt returns clean rewritten prompt
    const rewriteRes = await api<{ ok: boolean; rewritten: string }>(
      `/api/task-cards/${taskLineIdA}/rewrite-prompt`,
      {
        method: "POST",
        body: JSON.stringify({ draft: "帮我把任务卡审批和盲评接口写好并测通" }),
      },
    );
    expect(rewriteRes.status).toBe(200);
    expect(rewriteRes.body.ok).toBe(true);
    expect(rewriteRes.body.rewritten.length).toBeGreaterThan(10);

    // POST /api/task-cards/:taskLineId/approve transitions awaiting_approval -> running in-place
    const approveRes = await api<{ ok: boolean; phase: string; liveTaskCard: { phase: string; approvalRequired: boolean } }>(
      `/api/task-cards/${taskLineIdA}/approve`,
      { method: "POST", body: JSON.stringify({}) },
    );
    expect(approveRes.status).toBe(200);
    expect(approveRes.body.phase).toBe("running");
    expect(approveRes.body.liveTaskCard.approvalRequired).toBe(false);

    // v0.6.10: background workers never lock the lead (chat / steer stays free); progress shows as its activity
    const leadAfterApprove = srv.store.getSnapshot().bots.find((b) => b.id === botA.id)!;
    expect(leadAfterApprove.busy).toBe(false);
    expect(leadAfterApprove.currentActivity).toContain("统筹执行中");

    // POST /api/task-cards/:taskLineId/cancel removes card from chat, marks failed, releases Lead
    const cancelRes = await api<{ ok: boolean; cancelled: boolean }>(
      `/api/task-cards/${taskLineIdA}/cancel`,
      { method: "POST", body: JSON.stringify({}) },
    );
    expect(cancelRes.status).toBe(200);
    expect(cancelRes.body.cancelled).toBe(true);

    const snapAfterCancel = srv.store.getSnapshot();
    expect(
      (snapAfterCancel.messagesByThread[group.threadId] ?? []).some(
        (m) => m.kind === "task_card" && m.liveTaskCard?.taskLineId === taskLineIdA,
      ),
    ).toBe(false);
    expect(snapAfterCancel.bots.find((b) => b.id === botA.id)!.busy).toBe(false);
    expect(snapAfterCancel.taskLines.find((t) => t.id === taskLineIdA)!.status).toBe("failed");

    // Blind adoption endpoint: attach blindResult and adopt winner
    srv.store.mutate("seed_blind_result", (draft) => {
      const targetTl = draft.taskLines.find((t) => t.id === spawnB.body.taskLineId);
      if (targetTl?.liveTaskCard) {
        targetTl.liveTaskCard.blindResult = {
          labRunId: "lab_test_01",
          summary: "盲评结果",
          rankings: [
            { workerId: "wrk_win_1", role: "Contender A", model: "gpt-5.4", output: "采用方案 A 的架构设计" },
          ],
        };
      }
    });
    const adoptRes = await api<{ ok: boolean; winnerWorkerId: string; message: Message }>(
      `/api/task-cards/${spawnB.body.taskLineId}/adopt-blind`,
      { method: "POST", body: JSON.stringify({ workerId: "wrk_win_1" }) },
    );
    expect(adoptRes.status).toBe(200);
    expect(adoptRes.body.ok).toBe(true);
    expect(adoptRes.body.winnerWorkerId).toBe("wrk_win_1");
    expect(adoptRes.body.message.text).toContain("Contender A");
  });

  it("9. Screen recording returns prompt without OS popup, 7-dim workflows, tier routing + quota fallback, decoupled autoApprove & instant live task card", async () => {
    // 1) macOS screen_recording always returns "prompt" safely without probing CGWindowListCopyWindowInfo
    const macPerms = probeMacPermissions();
    const screenPerm = macPerms.find((p) => p.id === "screen_recording");
    expect(screenPerm?.status).toBe("prompt");

    // 2) 6 built-in 7-dimension workflow presets
    const cwRes = await api<{ ok: boolean; coreWorkflows: CoreWorkflowRhythm[] }>("/api/core-workflows");
    expect(cwRes.status).toBe(200);
    const byId = new Map(cwRes.body.coreWorkflows.map((w) => [w.id, w]));
    expect(byId.get("smart")).toMatchObject({ workMode: "auto", specSplit: "auto", approvalMode: "auto", modelTier: "auto", effortLevel: "auto", execution: "auto", verification: "auto", verifierModel: "auto" });
    expect(byId.get("fast-direct")).toMatchObject({ name: "轻量直出", workMode: "solo", specSplit: "off", approvalMode: "off", effortLevel: "low", execution: "direct", verification: "off", verifierModel: "auto", requirePlanApproval: false });
    expect(byId.get("daily")).toMatchObject({ workMode: "solo", specSplit: "on", approvalMode: "on", effortLevel: "medium", execution: "tdd", verification: "basic_check", verifierModel: "self", requirePlanApproval: true });
    expect(byId.get("parallel")).toMatchObject({ workMode: "parallel", specSplit: "on", approvalMode: "on", modelTier: "sub_flagship", effortLevel: "medium", execution: "direct", verification: "basic_check", verifierModel: "self", requirePlanApproval: true });
    expect(byId.get("pool")).toMatchObject({ workMode: "self_claim", specSplit: "on", approvalMode: "on", modelTier: "mainstream", effortLevel: "medium", execution: "direct", verification: "basic_check", verifierModel: "self", requirePlanApproval: true });
    expect(byId.get("blind-pk")).toMatchObject({ name: "模型竞争", workMode: "blind", specSplit: "off", approvalMode: "auto", modelTier: "sub_flagship", effortLevel: "auto", execution: "direct", verification: "off", verifierModel: "auto", requirePlanApproval: false });

    // 3) Model Tier Routing CRUD + Quota Auto-Fallback
    const getTier = await api<{ ok: boolean; config: ModelTierRoutingConfig }>("/api/model-lab/tier-routing");
    expect(getTier.status).toBe(200);
    expect(getTier.body.config.defaultThresholds).toEqual({ fiveHourMinPct: 15, sevenDayMinPct: 10 });
    expect(getTier.body.config.domains.default?.flagship?.length).toBeGreaterThan(0);
    expect(getTier.body.config.domains.default?.sub_flagship?.length).toBeGreaterThan(0);

    const customCfg: ModelTierRoutingConfig = {
      defaultThresholds: { fiveHourMinPct: 20, sevenDayMinPct: 10 },
      domains: {
        default: {
          sub_flagship: [
            { id: "slot_1", engine: "claude", model: "claude-opus-5-5", label: "Claude Opus 5.5" },
            { id: "slot_2", engine: "openai", model: "gpt-6-luna", label: "GPT-6 Luna" },
          ],
        },
      },
      updatedAt: Date.now(),
    };
    const putTier = await api<{ ok: boolean; config: ModelTierRoutingConfig }>("/api/model-lab/tier-routing", {
      method: "PUT",
      body: JSON.stringify(customCfg),
    });
    expect(putTier.status).toBe(200);
    expect(fs.existsSync(path.join(tmpDir, "model-tier-routing.json"))).toBe(true);

    // Quota auto-fallback: claude 5h is 8% (< 20%) -> skips to openai API-key slot (no window checks)
    const mockStatuses: EngineAccountStatus[] = [
      {
        engine: "claude",
        label: "Claude",
        cliInstalled: true,
        apiKeyConfigured: false,
        defaultModel: "claude-opus-5-5",
        available: true,
        quota: {
          fiveHourUsedPct: 92,
          weeklyUsedPct: 30,
          fiveHourAvailable: true,
          fiveHourLeftPct: 8,
          sevenDayAvailable: true,
          sevenDayLeftPct: 70,
          tokensToday: 1000,
          turnsToday: 5,
          estimatedCostUsd: 0,
          status: "warning",
        },
      },
      {
        engine: "openai",
        label: "OpenAI",
        cliInstalled: false,
        apiKeyConfigured: true,
        defaultModel: "gpt-6-luna",
        available: true,
        quota: {
          fiveHourUsedPct: 0,
          weeklyUsedPct: 0,
          fiveHourAvailable: false,
          sevenDayAvailable: false,
          tokensToday: 0,
          turnsToday: 0,
          estimatedCostUsd: 0,
          status: "healthy",
        },
      },
    ];
    const resolved = resolveModelForTier(srv.store, "default", "sub_flagship", { engineStatuses: mockStatuses });
    expect(resolved.slot?.model).toBe("gpt-6-luna");
    expect(resolved.fallbackReason).toContain("5h配额不足");

    // spawnWorkers resolves modelTier automatically when worker omits explicit model
    const snap = srv.store.getSnapshot();
    const group = snap.groups[0]!;
    const leadBot = snap.bots[0]!;
    const tierSpawn = spawnWorkers(srv.store, {
      parentThreadId: group.threadId,
      fromBotId: leadBot.id,
      modelTier: "sub_flagship",
      approvalRequired: false,
      workers: [{ role: "Tier Worker", task: "Implement backend queue" }],
    });
    expect(tierSpawn.ok).toBe(true);
    expect(tierSpawn.workers[0]?.model).toBe("claude-opus-5-5");
    if (tierSpawn.taskLineId) {
      await api(`/api/task-cards/${tierSpawn.taskLineId}/cancel`, {
        method: "POST",
        body: JSON.stringify({}),
      });
    }

    // Reset restores AA defaults with differentiated chains across all 6 domains
    const resetTier = await api<{ ok: boolean; config: ModelTierRoutingConfig }>("/api/model-lab/tier-routing/reset", {
      method: "POST",
      body: JSON.stringify({}),
    });
    expect(resetTier.status).toBe(200);
    expect(resetTier.body.config.defaultThresholds).toEqual({ fiveHourMinPct: 15, sevenDayMinPct: 10 });
    for (const dom of ["default", "frontend", "backend", "mobile", "debug", "docs"] as const) {
      expect(resetTier.body.config.domains[dom]?.flagship?.length).toBeGreaterThan(0);
      expect(resetTier.body.config.domains[dom]?.sub_flagship?.length).toBeGreaterThan(0);
      expect(resetTier.body.config.domains[dom]?.mainstream?.length).toBeGreaterThan(0);
      expect(resetTier.body.config.domains[dom]?.value?.length).toBeGreaterThan(0);
    }
    // Differentiated domain leaders: frontend flagship != backend flagship
    expect(resetTier.body.config.domains.frontend?.flagship?.[0]?.model).not.toBe(
      resetTier.body.config.domains.backend?.flagship?.[0]?.model,
    );

    // 4) Decoupled resolveBotAutoApprove + buildSystemContext directives + Server-Enforced Workflow Orchestrator
    await api(`/api/groups/${group.id}`, {
      method: "PATCH",
      body: JSON.stringify({ requirePlanApproval: true }),
    });
    expect(resolveBotAutoApprove(leadBot, srv.store.getSnapshot(), group.threadId)).toBe(true);

    const sysCtxVerify = buildSystemContext(
      srv.store.getSnapshot(),
      group.threadId,
      leadBot,
      true,
      null,
      srv.store,
      {
        mode: "parallel",
        specSplit: "on",
        approvalMode: "off",
        verification: "full_test",
        verifierModel: "model:gpt-6.2-astra",
      },
    );
    expect(sysCtxVerify).toContain("Ticket Split");
    expect(sysCtxVerify).toContain("Execute directly without pausing");
    expect(sysCtxVerify).toContain("gpt-6.2-astra");

    // Server-Enforced Workflow Orchestrator:
    // 1) Instant Live Task Card created with ZERO bottom placeholder bubble leaked during planning!
    // 2) approvalMode: "on" FORCES awaiting_approval even if Lead ignores MCP and returns plain text!
    let releaseTurn!: () => void;
    const turnGate = new Promise<void>((r) => {
      releaseTurn = r;
    });
    let sawInstantCardDuringTurn = false;
    let sawLeakedEmptyPlaceholder = false;
    const msgCountBefore = (srv.store.getSnapshot().messagesByThread[group.threadId] ?? []).length;
    postThreadMessage(
      srv.store,
      group.threadId,
      { text: "请拆单并行执行架构升级", targetBotId: leadBot.id, rhythmId: "parallel" },
      {
        customRunner: async () => {
          const midMsgs = srv.store.getSnapshot().messagesByThread[group.threadId] ?? [];
          const added = midMsgs.slice(msgCountBefore);
          sawInstantCardDuringTurn = added.some(
            (m) => m.kind === "task_card" && m.liveTaskCard?.leadBotId === leadBot.id && m.liveTaskCard.phase === "dispatching",
          );
          sawLeakedEmptyPlaceholder = added.some(
            (m) => m.role === "bot" && m.kind === "text",
          );
          await turnGate;
          return '```json\n{"title":"架构升级并行方案","workers":[{"role":"后端改造","task":"实现并行队列"},{"role":"前端适配","task":"更新实时任务卡"}]}\n```';
        },
      },
    );
    await new Promise((r) => setTimeout(r, 40));
    expect(sawInstantCardDuringTurn).toBe(true);
    expect(sawLeakedEmptyPlaceholder).toBe(false);
    releaseTurn();
    await new Promise((r) => setTimeout(r, 80));

    // Must be paused in awaiting_approval (zero bypass!) with NO leaked bot text bubble
    const gatedSnap = srv.store.getSnapshot();
    const gatedTl = gatedSnap.taskLines.find(
      (t) => t.threadId === group.threadId && t.liveTaskCard?.title === "架构升级并行方案",
    );
    expect(gatedTl).toBeDefined();
    expect(gatedTl?.status).toBe("waiting_user");
    expect(gatedTl?.liveTaskCard?.phase).toBe("awaiting_approval");
    expect(gatedTl?.liveTaskCard?.workers).toHaveLength(2);
    expect(gatedSnap.bots.find((b) => b.id === leadBot.id)?.busy).toBe(false);

    // Approve -> workers execute -> Lead delivers ONE clean final message -> task_card removed & TaskLine done!
    const approveResult = approveLiveTaskCard(srv.store, gatedTl!.id, {
      triggerAsync: true,
      customWorkerRunner: async ({ role }) => `${role} 已完成交付`,
      leadCustomRunner: async () => "最终汇总交付完成：后端与前端升级已全部落地。",
    });
    expect(approveResult.ok).toBe(true);
    await new Promise((r) => setTimeout(r, 140));

    const finalSnap = srv.store.getSnapshot();
    const remainingLeadCards = (finalSnap.messagesByThread[group.threadId] ?? []).filter(
      (m) => m.kind === "task_card" && m.liveTaskCard?.taskLineId === gatedTl!.id,
    );
    expect(remainingLeadCards).toHaveLength(0);
    const archivedTl = finalSnap.taskLines.find((t) => t.id === gatedTl!.id);
    expect(archivedTl?.status).toBe("done");
    expect(archivedTl?.liveTaskCard?.phase).toBe("completed");
    expect(finalSnap.bots.find((b) => b.id === leadBot.id)?.busy).toBe(false);
    const deliveryMsgs = (finalSnap.messagesByThread[group.threadId] ?? [])
      .slice(msgCountBefore)
      .filter((m) => m.role === "bot" && m.kind === "text" && m.senderBotId === leadBot.id);
    expect(deliveryMsgs).toHaveLength(1);
    expect(deliveryMsgs[0]?.text).toContain("最终汇总交付完成");
  });

  it("10. Server-enforced self_claim, solo+approval, resolveTopModelsForTier diversity, and legacy thinkingPreset migration preserving custom presets", async () => {
    const snap = srv.store.getSnapshot();
    const group = snap.groups[0]!;
    const leadBot = snap.bots[0]!;

    // 1) resolveTopModelsForTier picks 3 distinct cross-family contenders (Anthropic / OpenAI / Google)
    const contenders = resolveTopModelsForTier(srv.store, "frontend", "sub_flagship", 3);
    expect(contenders).toHaveLength(3);
    const engines = new Set(contenders.map((c) => c.engine));
    expect(engines.size).toBe(3);

    // 2) parseStructuredWorkflowPlan handles both JSON fences and numbered fallback lists
    const jsonPlan = parseStructuredWorkflowPlan(
      '```json\n{"title":"自领拆分","claimTasks":[{"title":"接口","prompt":"实现接口"},{"title":"单测","prompt":"补齐单测"}],"workerCount":2}\n```',
      "self_claim",
      "fallback",
      "raw req",
    );
    expect(jsonPlan.title).toBe("自领拆分");
    expect(jsonPlan.claimTasks).toHaveLength(2);
    expect(jsonPlan.workerCount).toBe(2);

    const fallbackPlan = parseStructuredWorkflowPlan(
      "1. 梳理状态机：确认审批门禁边界\n2. 补齐回归测试：验证全流程闭环",
      "solo",
      "fallback",
      "raw req",
    );
    expect(fallbackPlan.steps).toHaveLength(2);
    expect(fallbackPlan.steps[0]?.title).toBe("梳理状态机");

    // 3) Solo + approvalMode === "on" (rhythmId: "daily"): forces awaiting_approval with NO leaked placeholder, then executes on approve
    const beforeSoloCount = (srv.store.getSnapshot().messagesByThread[group.threadId] ?? []).length;
    postThreadMessage(
      srv.store,
      group.threadId,
      { text: "梳理权限模型并补齐边界测试", targetBotId: leadBot.id, rhythmId: "daily" },
      {
        customRunner: async () =>
          '```json\n{"title":"权限模型边界加固","steps":[{"title":"审计现有策略","prompt":"检查权限边界"},{"title":"补充单测","prompt":"跑通回归"}]}\n```',
      },
    );
    await new Promise((r) => setTimeout(r, 80));

    const soloGatedSnap = srv.store.getSnapshot();
    const soloTl = soloGatedSnap.taskLines.find(
      (t) => t.threadId === group.threadId && t.liveTaskCard?.title === "权限模型边界加固",
    );
    expect(soloTl).toBeDefined();
    expect(soloTl?.status).toBe("waiting_user");
    expect(soloTl?.liveTaskCard?.mode).toBe("solo");
    expect(soloTl?.liveTaskCard?.phase).toBe("awaiting_approval");
    expect(soloTl?.liveTaskCard?.steps).toHaveLength(2);
    const leakedSoloMsgs = (soloGatedSnap.messagesByThread[group.threadId] ?? [])
      .slice(beforeSoloCount)
      .filter((m) => m.role === "bot" && m.kind === "text");
    expect(leakedSoloMsgs).toHaveLength(0);

    approveLiveTaskCard(srv.store, soloTl!.id, {
      triggerAsync: true,
      leadCustomRunner: async () => "已完成权限模型审计与单测补充。",
    });
    await new Promise((r) => setTimeout(r, 120));

    const soloDoneSnap = srv.store.getSnapshot();
    expect(soloDoneSnap.taskLines.find((t) => t.id === soloTl!.id)?.status).toBe("done");
    expect(
      (soloDoneSnap.messagesByThread[group.threadId] ?? []).some(
        (m) => m.kind === "task_card" && m.liveTaskCard?.taskLineId === soloTl!.id,
      ),
    ).toBe(false);
    const soloDelivered = (soloDoneSnap.messagesByThread[group.threadId] ?? [])
      .slice(beforeSoloCount)
      .filter((m) => m.role === "bot" && m.kind === "text" && m.senderBotId === leadBot.id);
    expect(soloDelivered).toHaveLength(1);
    expect(soloDelivered[0]?.text).toContain("已完成权限模型审计");

    // 4) Legacy thinkingPresets migration preserves custom user presets while migrating built-ins to [preset_all_in]
    srv.store.mutate("inject_legacy_presets_for_migration_test", (draft) => {
      draft.thinkingPresets = [
        {
          id: "preset_rigorous_fullstack",
          name: "全栈严谨模式",
          slotSkillMap: { 前端: "sk_builtin_frontend" },
          isBuiltIn: true,
          updatedAt: Date.now(),
        },
        {
          id: "preset_lightweight_guard",
          name: "轻量快反",
          slotSkillMap: { 排查调试: "sk_sp_debugging" },
          isBuiltIn: true,
          updatedAt: Date.now(),
        },
        {
          id: "preset_user_custom_1",
          name: "我的专属自定义方案",
          slotSkillMap: { 后端: "sk_builtin_backend" },
          isBuiltIn: false,
          updatedAt: Date.now(),
        },
      ];
      draft.activeThinkingPresetId = "preset_rigorous_fullstack";
    });
    const migratedSnap = srv.store.getSnapshot();
    expect(migratedSnap.thinkingPresets?.map((p) => p.id)).toEqual([
      "preset_all_in",
      "preset_user_custom_1",
    ]);
    expect(migratedSnap.activeThinkingPresetId).toBe("preset_all_in");
  });
});
