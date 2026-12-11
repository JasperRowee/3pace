import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Bot, Group, Message, ThreadSummary } from "@3pace/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ThreePaceStore } from "../db.ts";
import { postThreadMessage } from "../chat-engine.ts";
import {
  READ_ONLY_BLOCKED_MCP_TOOLS,
  buildTurnPolicyDirective,
  detectActionableBuildIntent,
  isNaturalWorkflowGreenlight,
  resolveTurnPolicy,
} from "../chat/turn-policy.ts";
import {
  READ_ONLY_RESUME_TOKEN_CEILING,
  finalizeLiveTaskCardOnTurnEnd,
  resolveRecentThreadInputTokens,
  shouldSkipCliResumeForTurn,
  startThinkingHeartbeat,
} from "../ai/turn-runtime.ts";
import {
  getLocalBotRuntimeDebug,
  listActiveLocalBotProcesses,
  prepareCollabMcpBridge,
  startThreadAiRun,
  stopAllAiRuns,
} from "../ai/runner.ts";
import { runCliEngine } from "../ai/stream-exec.ts";
import { proposeWorkflow } from "../runtime/workflow-compiler.ts";
import { type RunningThreePaceServer, startThreePaceServer } from "../index.ts";

const COLLAB_MCP_SERVER_PATH = path.resolve(import.meta.dirname, "../ai/collab-mcp-server.mjs");

const tempDirs: string[] = [];
const runningServers: RunningThreePaceServer[] = [];

function makeTempDir(prefix = "3pace-deep-policy-rt-"): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function makeBot(id = "bot_lead_architect", name = "Nova"): Bot {
  return {
    id,
    name,
    title: "Lead Architect",
    ownerId: "me",
    ownerName: "Owner",
    ownerDeviceName: "Mac",
    engine: "antigravity",
    model: "gemini-2.5-pro",
    memoryGeneral: "",
    memoryOwnerPrivate: "",
    systemPrompt: `You are ${name}.`,
    callPolicy: {
      allowedCallers: ["*"],
      allowChatAndRead: true,
      allowDocAndSheetWrite: true,
      allowShellExecution: true,
      allowMiniAppWrite: true,
      allowBrowserControl: true,
      allowOsControl: false,
      exposeOwnerPrivateMemoryInGroups: false,
    },
    skillIds: [],
    busy: false,
    currentActivity: null,
    dmThreadId: `thr_dm_${id}`,
    createdAt: Date.now(),
  };
}

function seedWorkspace(store: ThreePaceStore) {
  const now = Date.now();
  const bot = makeBot();
  const groupThreadId = "thr_grp_deep_seam";
  const groupId = "grp_deep_seam";

  store.mutate("seed_deep_seam", (snap) => {
    snap.me.assistantBotId = bot.id;
    snap.bots.push(bot);
    const dmThread: ThreadSummary = {
      id: bot.dmThreadId,
      kind: "bot_dm",
      targetId: bot.id,
      title: bot.name,
      subtitle: bot.title,
      pinned: false,
      hidden: false,
      unreadCount: 0,
      lastMessagePreview: "",
      lastMessageAt: now,
    };
    const grpThread: ThreadSummary = {
      id: groupThreadId,
      kind: "group",
      targetId: groupId,
      title: "Architecture Room",
      pinned: false,
      hidden: false,
      unreadCount: 0,
      lastMessagePreview: "",
      lastMessageAt: now,
    };
    const group: Group = {
      id: groupId,
      name: "Architecture Room",
      threadId: groupThreadId,
      memberFriendIds: [],
      memberBotIds: [bot.id],
      defaultResponder: { kind: "bot", botId: bot.id },
      approvalPolicy: "strict",
      workflowTopMode: "discuss",
      discussionState: { enabled: true, style: "free" },
      createdAt: now,
      updatedAt: now,
    };
    snap.threads.push(dmThread, grpThread);
    snap.groups.push(group);
    snap.messagesByThread[bot.dmThreadId] = [];
    snap.messagesByThread[groupThreadId] = [];
  });

  return { bot, dmThreadId: bot.dmThreadId, groupThreadId, groupId };
}

async function callMcpJsonRpc<T = unknown>(
  envOverrides: Record<string, string>,
  request: { method: string; params?: Record<string, unknown> },
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const child = spawn(process.execPath, [COLLAB_MCP_SERVER_PATH], {
      stdio: ["pipe", "pipe", "pipe"],
      env: {
        ...process.env,
        THREEPACE_SERVER_URL: "http://127.0.0.1:1",
        ...envOverrides,
      },
    });
    let stdoutBuf = "";
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`MCP ${request.method} timed out`));
    }, 8_000);

    child.stdout.on("data", (chunk: Buffer) => {
      stdoutBuf += chunk.toString("utf8");
      const lines = stdoutBuf.split("\n");
      stdoutBuf = lines.pop() ?? "";
      for (const line of lines) {
        if (!line.trim()) continue;
        try {
          const parsed = JSON.parse(line) as { id?: number; result?: T; error?: { message?: string } };
          if (parsed.id === 1) {
            clearTimeout(timer);
            child.kill();
            if (parsed.error) {
              reject(new Error(parsed.error.message || "MCP RPC error"));
            } else {
              resolve(parsed.result as T);
            }
            return;
          }
        } catch {
          // ignore partial non-JSON lines
        }
      }
    });
    child.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, ...request })}\n`);
  });
}

afterEach(async () => {
  vi.useRealTimers();
  stopAllAiRuns();
  while (runningServers.length > 0) {
    const srv = runningServers.pop()!;
    await srv.close();
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // ignore cleanup failures
    }
  }
});

describe("Deep Modules: TurnPolicy, TurnRuntime & Unified ProposedWorkflowCard Seam", () => {
  it("1. resolveTurnPolicy enforces orthogonal policy, blocks silent re-lock ambush, and switches buildTurnPolicyDirective on actionableBuildIntent", async () => {
    // 1a. Explicit non-discuss permissionMode NEVER gets ambushed back into discuss/read_only by stale room state
    for (const mode of ["default", "full_auto", "approval", "review_each"] as const) {
      const policy = resolveTurnPolicy({
        userText: "重构权限策略模块",
        permissionMode: mode,
        workflowTopMode: "discuss",
        groupWorkflowTopMode: "discuss",
        groupDiscussion: { enabled: true, style: "free" },
        groupApprovalPolicy: "strict",
      });
      expect(policy.collaborationMode).toBe("execute");
      expect(policy.sandboxMode).toBe("workspace_write");
      expect(policy.readOnly).toBe(false);
      expect(policy.approvalPolicy).toBe(mode === "full_auto" ? "auto" : "ask");
    }

    // 1b. Front-desk session in execute mode demonstrates orthogonal collaborationMode vs sandboxMode
    const frontPolicy = resolveTurnPolicy({
      userText: "检查一下当前进度",
      permissionMode: "default",
      sessionRole: "front",
    });
    expect(frontPolicy.collaborationMode).toBe("execute");
    expect(frontPolicy.sandboxMode).toBe("read_only");

    // 1c. Actionable build intent vs pure conceptual discussion in discuss mode
    const buildPrompts = [
      "先把1-2做出来",
      "帮我改一下这个登录逻辑",
      "替换现在的权限标记判断",
      "派给 Nova 和 Taffy 并行完成",
      "实现 TurnPolicy 与 TurnRuntime 深模块",
      "修复 pid 为 null 的问题",
    ];
    for (const prompt of buildPrompts) {
      expect(detectActionableBuildIntent(prompt), `expected true for: ${prompt}`).toBe(true);
      const p = resolveTurnPolicy({ permissionMode: "discuss", userText: prompt });
      expect(p.collaborationMode).toBe("discuss");
      expect(p.sandboxMode).toBe("read_only");
      expect(p.approvalPolicy).toBe("ask");
      expect(p.actionableBuildIntent).toBe(true);
      const directive = buildTurnPolicyDirective(p);
      expect(directive).toContain("必须在本轮同时调用 `propose_workflow`");
      expect(directive).toContain("verifyMode");
      expect(directive).toContain("approvalRequired");
    }

    const conceptualPrompts = [
      "你对这个架构方案怎么看？",
      "优化这块性能有什么思路？",
      "如果把状态机改成事件驱动呢？",
      "如果重构这一层会有什么风险呢？",
      "What do you think about this design?",
    ];
    for (const prompt of conceptualPrompts) {
      expect(detectActionableBuildIntent(prompt), `expected false for: ${prompt}`).toBe(false);
      const p = resolveTurnPolicy({ permissionMode: "discuss", userText: prompt });
      expect(p.collaborationMode).toBe("discuss");
      expect(p.actionableBuildIntent).toBe(false);
      const directive = buildTurnPolicyDirective(p);
      expect(directive).toContain("不要调用 `propose_workflow`");
    }

    // 1d. READ_ONLY_BLOCKED_MCP_TOOLS blocks mutating/direct-exec tools while admitting propose_workflow
    expect(READ_ONLY_BLOCKED_MCP_TOOLS.has("compile_and_dispatch_workflow")).toBe(true);
    expect(READ_ONLY_BLOCKED_MCP_TOOLS.has("spawn_workers")).toBe(true);
    expect(READ_ONLY_BLOCKED_MCP_TOOLS.has("propose_execution_plan")).toBe(true);
    expect(READ_ONLY_BLOCKED_MCP_TOOLS.has("doc_apply_ops")).toBe(true);
    expect(READ_ONLY_BLOCKED_MCP_TOOLS.has("update_doc")).toBe(true);
    expect(READ_ONLY_BLOCKED_MCP_TOOLS.has("create_doc")).toBe(true);
    expect(READ_ONLY_BLOCKED_MCP_TOOLS.has("propose_workflow")).toBe(false);
    expect(READ_ONLY_BLOCKED_MCP_TOOLS.has("read_doc")).toBe(false);

    // 1e. End-to-end postThreadMessage in a discuss-enabled group with explicit permissionMode="default"
    const store = new ThreePaceStore(makeTempDir());
    const { groupThreadId } = seedWorkspace(store);
    let capturedReadOnly: boolean | undefined;
    let resolveTurn!: () => void;
    const turnDone = new Promise<void>((r) => {
      resolveTurn = r;
    });

    postThreadMessage(
      store,
      groupThreadId,
      {
        text: "请直接实现新的接口",
        permissionMode: "default",
        workflowTopMode: "discuss", // even if stale UI payload still carried workflowTopMode="discuss"
      },
      {
        customRunner: async (ctx) => {
          capturedReadOnly = ctx.readOnly;
          resolveTurn();
          return "已在可写模式下完成实现";
        },
      },
    );
    await turnDone;
    expect(capturedReadOnly).toBe(false);
  });

  it("2. isNaturalWorkflowGreenlight matches short imperative approvals and triggers startProposedWorkflow in-place without redundant turn", () => {
    const greenlights = [
      "开工",
      "开始",
      "做吧",
      "改吧",
      "动吧",
      "批准",
      "批准执行",
      "按这个做",
      "就按这个来",
      "可以做",
      "去改吧",
      "好的，做吧！",
      "@Nova 批准执行。",
    ];
    for (const phrase of greenlights) {
      expect(isNaturalWorkflowGreenlight(phrase), `expected true for: ${phrase}`).toBe(true);
    }

    const nonGreenlights = [
      "",
      "可以做吗？",
      "做吧？",
      "先别做",
      "做吧，但是先把第一步改成串行",
      "先把1-2做出来",
      "今天我们先讨论一下数据库迁移的整体规划",
    ];
    for (const phrase of nonGreenlights) {
      expect(isNaturalWorkflowGreenlight(phrase), `expected false for: ${phrase}`).toBe(false);
    }

    // End-to-end check: "做吧" starts a pending proposed workflow card in-place without spawning a discuss turn
    const store = new ThreePaceStore(makeTempDir());
    const { bot, groupThreadId } = seedWorkspace(store);
    const proposed = proposeWorkflow(store, {
      threadId: groupThreadId,
      botId: bot.id,
      spec: {
        mode: "solo",
        title: "重构 TurnPolicy",
        summary: "统一正交权限模型",
        steps: [{ title: "实现模块", instruction: "编写 turn-policy.ts" }],
      },
    });
    expect(proposed.ok).toBe(true);
    expect(proposed.liveTaskCard?.phase).toBe("proposed");

    let redundantDiscussTurnCalled = false;
    postThreadMessage(
      store,
      groupThreadId,
      { text: "做吧", permissionMode: "discuss" },
      {
        customRunner: async () => {
          redundantDiscussTurnCalled = true;
          return "should not spawn a redundant discuss turn";
        },
      },
    );

    expect(redundantDiscussTurnCalled).toBe(false);
    const updatedTl = store.getSnapshot().taskLines.find((tl) => tl.id === proposed.taskLineId);
    expect(updatedTl?.liveTaskCard?.phase).toBe("running");
  });

  it("3. runner.ts preserves phase='proposed' and 'awaiting_approval' cards on turn exit and cleans up unused solo ownTl", async () => {
    const store = new ThreePaceStore(makeTempDir());
    const { bot, groupThreadId } = seedWorkspace(store);

    let turnCompleted!: () => void;
    const completedPromise = new Promise<void>((r) => {
      turnCompleted = r;
    });

    let proposedTlId: string | undefined;
    const placeholder = startThreadAiRun(store, {
      threadId: groupThreadId,
      bot,
      userMsg: {
        id: "msg_user_build_12",
        threadId: groupThreadId,
        role: "user",
        kind: "text",
        text: "先把1-2做出来",
        createdAt: Date.now(),
      },
      isGroup: true,
      permissionMode: "discuss",
      readOnly: true,
      customRunner: async (ctx) => {
        ctx.onDelta("好的，我先梳理第 1–2 步的实现路径，并在下方附上可直接确认开工的工作流卡片。");
        const res = proposeWorkflow(store, {
          threadId: groupThreadId,
          botId: bot.id,
          spec: {
            mode: "solo",
            title: "落地第 1-2 步",
            summary: "抽离 TurnPolicy 与 TurnRuntime 深模块",
            verifyMode: "self",
            steps: [
              { title: "Step 1 · TurnPolicy", instruction: "实现正交权限模型" },
              { title: "Step 2 · TurnRuntime", instruction: "实现 PID 追踪与心跳" },
            ],
          },
        });
        proposedTlId = res.taskLineId;
        return "好的，我先梳理第 1–2 步的实现路径，并在下方附上可直接确认开工的工作流卡片。";
      },
      onTurnComplete: () => {
        turnCompleted();
      },
    });

    await completedPromise;

    const snapAfter = store.getSnapshot();
    const finalMsg = (snapAfter.messagesByThread[groupThreadId] ?? []).find(
      (m) => m.id === placeholder.id,
    );
    expect(finalMsg).toBeDefined();
    expect(finalMsg?.liveTaskCard?.phase).toBe("proposed");
    expect(finalMsg?.liveTaskCard?.taskLineId).toBe(proposedTlId);
    expect(finalMsg?.liveTaskCard?.proposedWorkflow?.title).toBe("落地第 1-2 步");
    expect(finalMsg?.liveTaskCard?.steps?.every((s) => s.status === "pending")).toBe(true);

    // Unused auto-created solo ownTl should have been cleaned up, leaving only the proposed workflow taskLine
    const threadTaskLines = snapAfter.taskLines.filter((tl) => tl.threadId === groupThreadId);
    expect(threadTaskLines).toHaveLength(1);
    expect(threadTaskLines[0]?.id).toBe(proposedTlId);
    expect(threadTaskLines[0]?.liveTaskCard?.phase).toBe("proposed");

    // Also verify finalizeLiveTaskCardOnTurnEnd preserves phase="awaiting_approval"
    const awaitingMsg: Message = {
      id: "msg_awaiting_gate",
      threadId: groupThreadId,
      role: "bot",
      kind: "task_card",
      text: "等待审批",
      createdAt: Date.now(),
      liveTaskCard: {
        taskLineId: "tl_gate_1",
        mode: "parallel",
        specEnabled: true,
        approvalRequired: true,
        phase: "awaiting_approval",
        leadBotId: bot.id,
        title: "并行迁移待批",
        startedAt: Date.now(),
        updatedAt: Date.now(),
        steps: [{ id: "st_1", title: "迁移数据", status: "pending" }],
      },
    };
    finalizeLiveTaskCardOnTurnEnd(awaitingMsg, "completed", Date.now() + 5000);
    expect(awaitingMsg.liveTaskCard?.phase).toBe("awaiting_approval");
    expect(awaitingMsg.liveTaskCard?.steps?.[0]?.status).toBe("pending");
  });

  it("4. TurnRuntime tracks real spawned OS child PID, runs zero-clone thinking heartbeat, and skips bloated >220K read-only agy --resume", async () => {
    const store = new ThreePaceStore(makeTempDir());
    const { bot, dmThreadId } = seedWorkspace(store);

    // 4a. Real OS child PID tracking through stream-exec `runCliEngine`
    const observedPids: Array<number | null> = [];
    let handlePidWhileAlive: number | null = null;
    const mockCliScript = path.join(store.dataDir, "mock-claude-stream.mjs");
    fs.writeFileSync(
      mockCliScript,
      [
        `#!${process.execPath}`,
        `process.stdout.write(JSON.stringify({ type: "stream_event", event: { delta: { text: "PID verified" } } }) + "\\n");`,
        `setTimeout(() => process.exit(0), 25);`,
      ].join("\n"),
      { encoding: "utf8", mode: 0o755 },
    );
    const handle = { controller: new AbortController(), pid: null as number | null };
    const cliOut = await runCliEngine(
      "claude",
      mockCliScript,
      "ping",
      handle,
      () => {},
      {
        onSpawnPid: (pid) => {
          observedPids.push(pid);
          if (pid !== null) {
            handlePidWhileAlive = handle.pid;
          }
        },
      },
    );
    expect(cliOut).toContain("PID verified");
    expect(observedPids).toHaveLength(2);
    expect(typeof observedPids[0]).toBe("number");
    expect(observedPids[0]!).toBeGreaterThan(0);
    expect(handlePidWhileAlive).toBe(observedPids[0]);
    expect(observedPids[1]).toBeNull();
    expect(handle.pid).toBeNull();

    // 4b. Active turn PID registration wired into `getLocalBotRuntimeDebug` & `listActiveLocalBotProcesses`
    let releaseRunner!: () => void;
    const holdTurn = new Promise<void>((r) => {
      releaseRunner = r;
    });
    let pidRegistered!: () => void;
    const pidReady = new Promise<void>((r) => {
      pidRegistered = r;
    });
    let doneTurn!: () => void;
    const turnFinished = new Promise<void>((r) => {
      doneTurn = r;
    });

    startThreadAiRun(store, {
      threadId: dmThreadId,
      bot,
      userMsg: {
        id: "msg_pid_test",
        threadId: dmThreadId,
        role: "user",
        kind: "text",
        text: "检查运行时 PID",
        createdAt: Date.now(),
      },
      isGroup: false,
      customRunner: async (ctx) => {
        ctx.onSpawnPid?.(42424);
        pidRegistered();
        await holdTurn;
        ctx.onSpawnPid?.(null);
        return "完成";
      },
      onTurnComplete: () => doneTurn(),
    });

    await pidReady;
    const debugDuringRun = getLocalBotRuntimeDebug(store, bot.id);
    expect(debugDuringRun?.pid).toBe(42424);
    expect(debugDuringRun?.activeProcessCount).toBeGreaterThanOrEqual(1);
    const procList = listActiveLocalBotProcesses(store);
    expect(procList.find((p) => p.botId === bot.id)?.pid).toBe(42424);

    releaseRunner();
    await turnFinished;
    expect(getLocalBotRuntimeDebug(store, bot.id)?.pid).toBeNull();

    // 4c. Zero-clone thinking heartbeat via `patchBotEntityFast`
    vi.useFakeTimers();
    const baseTime = 1_700_000_000_000;
    vi.setSystemTime(baseTime);

    store.patchBotEntityFast(bot.id, (b) => {
      b.busy = true;
      b.turnPhase = "thinking";
      b.currentActivity = null;
    });
    const mutateSpy = vi.spyOn(store, "mutate");
    const fastPatchSpy = vi.spyOn(store, "patchBotEntityFast");

    let activeTool = false;
    const hb = startThinkingHeartbeat({
      store,
      botId: bot.id,
      startedAt: baseTime,
      intervalMs: 10_000,
      hasActiveToolCall: () => activeTool,
    });

    vi.advanceTimersByTime(10_000);
    expect(store.getSnapshotReadOnly().bots.find((b) => b.id === bot.id)?.currentActivity).toBe(
      "正在深度思考… (10s)",
    );

    vi.advanceTimersByTime(10_000);
    expect(store.getSnapshotReadOnly().bots.find((b) => b.id === bot.id)?.currentActivity).toBe(
      "正在深度思考… (20s)",
    );
    // Must strictly use zero-clone patchBotEntityFast, NEVER full-snapshot store.mutate
    expect(fastPatchSpy).toHaveBeenCalled();
    expect(mutateSpy).not.toHaveBeenCalled();

    // Stops immediately once a tool call becomes active
    activeTool = true;
    vi.advanceTimersByTime(10_000);
    expect(hb.isStopped).toBe(true);
    vi.useRealTimers();

    // 4d. Smart Read-Only `--resume` Bloat Guard (>220K tokens on antigravity readOnly / front)
    expect(READ_ONLY_RESUME_TOKEN_CEILING).toBe(220_000);
    expect(
      shouldSkipCliResumeForTurn({
        readOnly: true,
        sessionRole: "worker",
        engine: "antigravity",
        previousInputTokens: 395_000,
      }),
    ).toBe(true);
    expect(
      shouldSkipCliResumeForTurn({
        readOnly: false,
        sessionRole: "front",
        engine: "antigravity-acp",
        previousInputTokens: 250_000,
      }),
    ).toBe(true);
    expect(
      shouldSkipCliResumeForTurn({
        readOnly: false,
        sessionRole: "worker",
        engine: "antigravity",
        previousInputTokens: 395_000,
      }),
    ).toBe(false);
    expect(
      shouldSkipCliResumeForTurn({
        readOnly: true,
        sessionRole: "worker",
        engine: "antigravity",
        previousInputTokens: 120_000,
      }),
    ).toBe(false);

    const recentTokens = resolveRecentThreadInputTokens(
      [
        {
          id: "m_1",
          threadId: dmThreadId,
          role: "bot",
          senderBotId: bot.id,
          kind: "text",
          text: "done",
          createdAt: Date.now(),
          usage: {
            inputTokens: 4_000,
            outputTokens: 900,
            cacheReadTokens: 340_000,
            cacheCreationTokens: 12_000,
            cacheHitRatio: 0.98,
          },
        } as Message,
      ],
      bot.id,
    );
    expect(recentTokens).toBe(356_000);
  });

  it("5. collab-mcp-server progressive-discloses read-only tools and adapts deprecated propose_execution_plan to propose_workflow", async () => {
    const dataDir = makeTempDir("3pace-mcp-ro-test-");
    const srv = await startThreePaceServer({ port: 0, host: "127.0.0.1", dataDir });
    runningServers.push(srv);
    const { bot, groupThreadId } = seedWorkspace(srv.store);

    const roBridge = prepareCollabMcpBridge(dataDir, groupThreadId, bot.id, undefined, {
      turnReadOnly: true,
    });
    expect(roBridge.env.THREE_PACE_TURN_READ_ONLY).toBe("1");

    // 5a. Read-only turn ListTools filters mutating workflow & doc-write tools while keeping propose_workflow
    const roList = await callMcpJsonRpc<{ tools: Array<{ name: string }> }>(
      { ...roBridge.env, THREEPACE_SERVER_URL: srv.baseUrl },
      { method: "tools/list", params: {} },
    );
    const roNames = new Set(roList.tools.map((t) => t.name));
    expect(roNames.has("propose_workflow")).toBe(true);
    expect(roNames.has("list_bots")).toBe(true);
    expect(roNames.has("read_doc")).toBe(true);
    expect(roNames.has("compile_and_dispatch_workflow")).toBe(false);
    expect(roNames.has("spawn_workers")).toBe(false);
    expect(roNames.has("doc_apply_ops")).toBe(false);
    expect(roNames.has("propose_execution_plan")).toBe(false);

    // Calling a blocked execution tool in read-only mode returns a clear error directing to propose_workflow
    const blockedCall = await callMcpJsonRpc<{ content: Array<{ text: string }>; isError?: boolean }>(
      { ...roBridge.env, THREEPACE_SERVER_URL: srv.baseUrl },
      {
        method: "tools/call",
        params: {
          name: "compile_and_dispatch_workflow",
          arguments: { title: "Should block", steps: [{ title: "s1", instruction: "i1" }] },
        },
      },
    );
    expect(blockedCall.isError).toBe(true);
    expect(blockedCall.content[0]?.text).toContain("propose_workflow");

    // 5b. Read-write turn ListTools still hides deprecated propose_execution_plan, and CallTool adapts it to ProposedWorkflowCard
    const rwBridge = prepareCollabMcpBridge(dataDir, groupThreadId, bot.id, undefined, {
      turnReadOnly: false,
    });
    expect(rwBridge.env.THREE_PACE_TURN_READ_ONLY).toBe("0");

    const rwList = await callMcpJsonRpc<{ tools: Array<{ name: string }> }>(
      { ...rwBridge.env, THREEPACE_SERVER_URL: srv.baseUrl },
      { method: "tools/list", params: {} },
    );
    const rwNames = new Set(rwList.tools.map((t) => t.name));
    expect(rwNames.has("compile_and_dispatch_workflow")).toBe(true);
    expect(rwNames.has("propose_workflow")).toBe(true);
    expect(rwNames.has("propose_execution_plan")).toBe(false);

    const adaptedCall = await callMcpJsonRpc<{ content: Array<{ text: string }>; isError?: boolean }>(
      { ...rwBridge.env, THREEPACE_SERVER_URL: srv.baseUrl },
      {
        method: "tools/call",
        params: {
          name: "propose_execution_plan",
          arguments: {
            title: "旧版计划自动升级",
            summary: "无缝转发至统一工作流卡片",
            steps: ["第一步：完成协议适配", "第二步：通过回归验证"],
          },
        },
      },
    );
    expect(adaptedCall.isError).toBeUndefined();
    const parsedAdapted = JSON.parse(adaptedCall.content[0]!.text) as {
      ok: boolean;
      taskLineId?: string;
      liveTaskCard?: { phase?: string; title?: string; steps?: Array<{ title: string }> };
    };
    expect(parsedAdapted.ok).toBe(true);
    expect(parsedAdapted.liveTaskCard?.phase).toBe("proposed");
    expect(parsedAdapted.liveTaskCard?.title).toBe("旧版计划自动升级");
    expect(parsedAdapted.liveTaskCard?.steps).toHaveLength(2);
  });
});
