import { execFile } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type {
  Bot,
  DiscussionChannelState,
  Group,
  LiveBrowserScreenshotResponse,
  LiveBrowserStatusResponse,
  WorkflowNetDefinition,
  WorkflowNetRun,
} from "@3pace/shared";
import { afterEach, describe, expect, it } from "vitest";
import { buildCliEngineArgs } from "../ai/stream-exec.ts";
import {
  buildDiscussionDirective,
  isExplicitExecutionGreenlight,
  postThreadMessage,
} from "../chat-engine.ts";
import { type RunningThreePaceServer, startThreePaceServer } from "../index.ts";
import type { BrowserProfilesResponse } from "../runtime/live-browser.ts";
import {
  createWorkflowNet,
  interpolateWorkflowTemplate,
  listWorkflowNets,
  resumeWorkflowNetRun,
  startWorkflowNetRun,
} from "../runtime/workflow-net.ts";
import {
  TOOL_DESCRIPTORS,
  invokeBrowserToolAsync,
  invokeRegisteredTool,
} from "../tool-registry.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const COLLAB_MCP_SERVER_PATH = path.resolve(__dirname, "../ai/collab-mcp-server.mjs");

const tempDirs: string[] = [];
const runningServers: RunningThreePaceServer[] = [];
const extraHttpServers: http.Server[] = [];

const origBridgeUrl = process.env.THREE_PACE_ELECTRON_BRIDGE_URL;
const origBridgeToken = process.env.THREE_PACE_ELECTRON_BRIDGE_TOKEN;
const origProfilesPath = process.env.THREE_PACE_BROWSER_PROFILES_PATH;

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

async function waitFor(predicate: () => boolean, timeoutMs = 4000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error("Timed out waiting for condition");
}

afterEach(async () => {
  if (origBridgeUrl === undefined) delete process.env.THREE_PACE_ELECTRON_BRIDGE_URL;
  else process.env.THREE_PACE_ELECTRON_BRIDGE_URL = origBridgeUrl;

  if (origBridgeToken === undefined) delete process.env.THREE_PACE_ELECTRON_BRIDGE_TOKEN;
  else process.env.THREE_PACE_ELECTRON_BRIDGE_TOKEN = origBridgeToken;

  if (origProfilesPath === undefined) delete process.env.THREE_PACE_BROWSER_PROFILES_PATH;
  else process.env.THREE_PACE_BROWSER_PROFILES_PATH = origProfilesPath;

  while (extraHttpServers.length > 0) {
    const s = extraHttpServers.pop()!;
    await new Promise<void>((resolve) => s.close(() => resolve()));
  }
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

describe("3pace v0.4.1 Server Upgrade", () => {
  // ── Deliverable 1 ──────────────────────────────────────────────────────────

  it("1. Physical CLI read-only lock enforces plan/disallowedTools on Claude, --sandbox read-only on Codex (including resume), and strips skip-permissions on AGY", () => {
    // Claude readOnly: true (even when autoApprove: true!)
    const claudeRo = buildCliEngineArgs("claude", "analyze architecture", {
      readOnly: true,
      autoApprove: true,
    });
    expect(claudeRo[claudeRo.indexOf("--permission-mode") + 1]).toBe("plan");
    expect(claudeRo).not.toContain("bypassPermissions");
    expect(claudeRo).not.toContain("acceptEdits");
    expect(claudeRo[claudeRo.indexOf("--disallowedTools") + 1]).toBe(
      "Edit,Write,NotebookEdit,Bash",
    );

    // Claude non-readOnly stays compatible
    const claudeRw = buildCliEngineArgs("claude", "implement feature", {
      readOnly: false,
      autoApprove: true,
    });
    expect(claudeRw[claudeRw.indexOf("--permission-mode") + 1]).toBe("bypassPermissions");
    expect(claudeRw).not.toContain("--disallowedTools");

    // Codex readOnly: true (fresh exec)
    const codexRo = buildCliEngineArgs("codex", "inspect repo", {
      readOnly: true,
      autoApprove: true,
    });
    expect(codexRo).not.toContain("--dangerously-bypass-approvals-and-sandbox");
    expect(codexRo[codexRo.indexOf("--sandbox") + 1]).toBe("read-only");

    // Codex readOnly: true (resume branch)
    const codexRoResume = buildCliEngineArgs("codex", "follow up question", {
      readOnly: true,
      autoApprove: true,
      resumeSessionId: "sess_abc123",
    });
    expect(codexRoResume).not.toContain("--dangerously-bypass-approvals-and-sandbox");
    expect(codexRoResume).toContain("resume");
    expect(codexRoResume[codexRoResume.indexOf("--sandbox") + 1]).toBe("read-only");

    // Codex non-readOnly keeps bypass flag
    const codexRw = buildCliEngineArgs("codex", "fix bug", {
      readOnly: false,
      autoApprove: true,
    });
    expect(codexRw).toContain("--dangerously-bypass-approvals-and-sandbox");

    // Antigravity-acp / antigravity readOnly: true passes --mode plan --sandbox and omits --dangerously-skip-permissions
    const agyAcpRo = buildCliEngineArgs("antigravity-acp", "review design", {
      readOnly: true,
      autoApprove: true,
    });
    expect(agyAcpRo).not.toContain("--dangerously-skip-permissions");
    expect(agyAcpRo[agyAcpRo.indexOf("--mode") + 1]).toBe("plan");
    expect(agyAcpRo).toContain("--sandbox");

    const agyRo = buildCliEngineArgs("antigravity", "review design", {
      readOnly: true,
      autoApprove: true,
    });
    expect(agyRo).not.toContain("--dangerously-skip-permissions");
    expect(agyRo[agyRo.indexOf("--mode") + 1]).toBe("plan");
    expect(agyRo).toContain("--sandbox");

    const agyRw = buildCliEngineArgs("antigravity-acp", "edit files", {
      readOnly: false,
      autoApprove: true,
    });
    expect(agyRw).toContain("--dangerously-skip-permissions");
    expect(agyRw).not.toContain("--mode");
    expect(agyRw).not.toContain("--sandbox");
  });

  it("2. isExplicitExecutionGreenlight accepts clear go-aheads and rejects caveats, extra changes, and questions", () => {
    const positives = [
      "开工",
      "开工吧",
      "开工吧！",
      "开始干",
      "去改吧",
      "动手吧",
      "按这个做",
      "按这个改。",
      "直接改吧",
      "确认开工",
      "批准执行",
      "可以开始了",
      "开始实现",
      "照这个来",
      "go ahead",
      "go ahead!",
      "start coding",
      "proceed",
      "let's build it",
      "ship it!",
      "@Simon 开工吧！",
      "@Codex go ahead.",
      "好的，按这个改",
      "按已确认的方案开工执行吧",
    ];
    for (const phrase of positives) {
      expect(isExplicitExecutionGreenlight(phrase), `expected TRUE for: ${phrase}`).toBe(true);
    }

    const negatives = [
      "",
      "   ",
      "好的",
      "可以",
      "方案不错",
      "我觉得没问题，还有 A 和 B 需要改",
      "方案不错，但是这里还需要看看",
      "可以，不过登录那块怎么处理？",
      "先讨论一下路由放到顶部好不好",
      "好的，顺便把数据库也查一下",
      "开工吗？",
      "go ahead, but fix the tests first",
      "proceed? wait let's discuss",
      "先别开工，再讨论一下细节",
    ];
    for (const phrase of negatives) {
      expect(isExplicitExecutionGreenlight(phrase), `expected FALSE for: ${phrase}`).toBe(false);
    }

    // buildDiscussionDirective contains 「获准再动手」 framing
    const directive = buildDiscussionDirective({ enabled: true, style: "free" });
    expect(directive).toContain("获准再动手");
    expect(directive).toContain("确认开工");
  });

  it("3. 「获准再动手」 state machine: read-only by default, greenlight phrase & POST /greenlight unlock ONE turn then auto-relock", async () => {
    const srv = await startThreePaceServer({
      port: 0,
      dataDir: makeTempDir("3pace-v041-greenlight-"),
    });
    runningServers.push(srv);

    const botRes = await api<{ ok: boolean; bot: Bot }>(srv.baseUrl, "/api/bots", {
      method: "POST",
      body: JSON.stringify({
        name: "Architect",
        title: "Lead",
        engine: "claude",
        model: "claude-sonnet-4-5",
      }),
    });
    const bot = botRes.body.bot;

    const grpRes = await api<{ ok: boolean; group: Group; threadId: string }>(
      srv.baseUrl,
      "/api/groups",
      {
        method: "POST",
        body: JSON.stringify({
          name: "获准再动手测试群",
          memberBotIds: [bot.id],
          discussionState: { enabled: true, style: "free" },
        }),
      },
    );
    const threadId = grpRes.body.threadId;
    const groupId = grpRes.body.group.id;

    const observedTurns: Array<{ readOnly?: boolean; userPrompt: string }> = [];
    const customRunner = async (ctx: {
      bot: Bot;
      threadId: string;
      signal: AbortSignal;
      onDelta: (d: string) => void;
      userPrompt: string;
      systemContext: string;
      readOnly?: boolean;
    }) => {
      observedTurns.push({ readOnly: ctx.readOnly, userPrompt: ctx.userPrompt });
      return `ack(readOnly=${String(ctx.readOnly)})`;
    };

    // Turn 1: Caveat message in 「获准再动手」 mode -> MUST stay readOnly: true
    postThreadMessage(
      srv.store,
      threadId,
      { text: "我觉得没问题，还有 A 和 B 需要改" },
      { customRunner },
    );
    await waitFor(() => observedTurns.length === 1);
    expect(observedTurns[0]?.readOnly).toBe(true);
    expect(observedTurns[0]?.userPrompt).toContain("获准再动手");

    // Turn 2: Explicit greenlight phrase -> MUST unlock readOnly: false for this turn, then auto re-lock!
    postThreadMessage(srv.store, threadId, { text: "开工吧！" }, { customRunner });
    await waitFor(() => observedTurns.length === 2);
    expect(observedTurns[1]?.readOnly).toBe(false);

    // Wait for finally auto-relock
    await waitFor(() => {
      const grp = srv.store.getSnapshot().groups.find((g) => g.id === groupId);
      return grp?.discussionState?.enabled === true && grp?.discussionState?.oneShotWriteUnlocked === false;
    });

    // Turn 3: Next regular message after delivery -> MUST be back to readOnly: true!
    postThreadMessage(srv.store, threadId, { text: "接下来我们看看性能瓶颈" }, { customRunner });
    await waitFor(() => observedTurns.length === 3);
    expect(observedTurns[2]?.readOnly).toBe(true);

    // Turn 4: POST /api/threads/:threadId/greenlight unlocks one-shot write & returns prompt when autoTrigger: true
    const glRes = await api<{
      ok: boolean;
      discussionState: DiscussionChannelState;
      prompt?: string;
    }>(srv.baseUrl, `/api/threads/${encodeURIComponent(threadId)}/greenlight`, {
      method: "POST",
      body: JSON.stringify({ autoTrigger: true }),
    });
    expect(glRes.status).toBe(200);
    expect(glRes.body.ok).toBe(true);
    expect(glRes.body.discussionState.enabled).toBe(true);
    expect(glRes.body.discussionState.oneShotWriteUnlocked).toBe(true);
    expect(typeof glRes.body.discussionState.unlockedAt).toBe("number");
    expect(glRes.body.prompt).toBe("按已确认的方案开工执行吧");

    // Even a non-phrase message runs writable because oneShotWriteUnlocked is true!
    postThreadMessage(
      srv.store,
      threadId,
      { text: "请把刚才讨论的改动全部落盘" },
      { customRunner },
    );
    await waitFor(() => observedTurns.length === 4);
    expect(observedTurns[3]?.readOnly).toBe(false);

    // Automatically re-locked after delivery (enabled stays true, oneShotWriteUnlocked becomes false)
    await waitFor(() => {
      const grp = srv.store.getSnapshot().groups.find((g) => g.id === groupId);
      return grp?.discussionState?.enabled === true && grp?.discussionState?.oneShotWriteUnlocked === false;
    });

    // Turn 5: Subsequent message is locked again!
    postThreadMessage(srv.store, threadId, { text: "顺便帮我重构一下登录模块" }, { customRunner });
    await waitFor(() => observedTurns.length === 5);
    expect(observedTurns[4]?.readOnly).toBe(true);
  });

  // ── Deliverable 2 ──────────────────────────────────────────────────────────

  it("4. Workflow Net v2: new presets, {{nodeId.output}} interpolation, real executeAgentNode, Stop verification hook retries & failure, and distill endpoint", async () => {
    const tmpDir = makeTempDir("3pace-v041-wfnet-");
    const srv = await startThreePaceServer({ port: 0, dataDir: tmpDir });
    runningServers.push(srv);

    // 4a. Curated presets (v0.5.0 replaced the v0.4.1 preset set with 8 curated workflows)
    const allNets = listWorkflowNets(srv.store);
    const ids = allNets.map((n) => n.id);
    expect(ids).toContain("tpl_design_direct");
    expect(ids).toContain("tpl_design_approve_parallel_tdd_review");
    expect(ids).toContain("tpl_blind_design_direct");
    expect(ids).toContain("tpl_design_parallel_tdd_verify_loop");
    expect(ids).toContain("tpl_script_watchdog");

    const tddPreset = allNets.find((n) => n.id === "tpl_design_approve_parallel_tdd_review")!;
    expect(tddPreset.nodes.map((n) => n.type)).toEqual(["trigger", "agent", "gate", "parallel", "agent"]);
    const tddParallel = tddPreset.nodes.find((n) => n.id === "n_parallel")!;
    expect(tddParallel.config.tddMode).toBe(true);
    expect(tddParallel.config.branches?.[0]?.instruction).toContain("{{n_design.output}}");

    const directPreset = allNets.find((n) => n.id === "tpl_design_direct")!;
    expect(directPreset.nodes.find((n) => n.id === "n_execute")?.config.instruction).toContain(
      "{{n_design.output}}",
    );

    const blindPreset = allNets.find((n) => n.id === "tpl_blind_design_direct")!;
    expect(blindPreset.nodes.find((n) => n.id === "n_blind")?.config.blindMode).toBe(true);

    const loopPreset = allNets.find((n) => n.id === "tpl_design_parallel_tdd_verify_loop")!;
    expect(loopPreset.nodes.find((n) => n.id === "n_loop")?.type).toBe("loop");

    // 4b. interpolateWorkflowTemplate unit check
    expect(
      interpolateWorkflowTemplate(
        "Design={{n_design.output}} | Prev={{prev.output}} | Sum={{summary}}",
        { n_design: "ARCH_SPEC_V1" },
        "PREV_STEP_OK",
        "SUMMARY_OK",
      ),
    ).toBe("Design=ARCH_SPEC_V1 | Prev=PREV_STEP_OK | Sum=SUMMARY_OK");

    // 4c. Real Bot execution callback + {{nodeId.output}} propagation + Stop verification hook retry-to-pass
    const markerFile = path.join(tmpDir, "stop-hook-marker.txt");
    const created = createWorkflowNet(srv.store, {
      name: "v041 端到端插值与 Stop Hook 验证",
      kind: "run",
      nodes: [
        { id: "n_trig", type: "trigger", label: "启动", x: 60, y: 140, config: { triggerKind: "manual" } },
        {
          id: "n_design",
          type: "agent",
          label: "只读设计",
          x: 300,
          y: 140,
          config: { access: "read", instruction: "输出架构方案" },
        },
        {
          id: "n_impl",
          type: "agent",
          label: "TDD 落地",
          x: 540,
          y: 140,
          config: {
            access: "write",
            tddMode: true,
            instruction: "根据设计实现：{{n_design.output}}",
            verifyCommand: `test -f "${markerFile}"`,
            maxVerifyRetries: 2,
          },
        },
        { id: "n_gate", type: "gate", label: "终审审批", x: 780, y: 140, config: { approverKind: "requester" } },
        {
          id: "n_post",
          type: "action",
          label: "发布总结",
          x: 1020,
          y: 140,
          config: {
            actionKind: "post_message",
            messageTemplate: "设计={{n_design.output}}；实现={{n_impl.output}}",
          },
        },
      ],
      edges: [
        { id: "e1", from: "n_trig", to: "n_design" },
        { id: "e2", from: "n_design", to: "n_impl" },
        { id: "e3", from: "n_impl", to: "n_gate" },
        { id: "e4", from: "n_gate", to: "n_post" },
      ],
    });
    expect(created.ok).toBe(true);

    const execLog: Array<{ nodeId: string; access: string; prompt: string }> = [];
    let implCalls = 0;
    const runRes = await startWorkflowNetRun(srv.store, created.net!.id, {
      executeAgentNode: async (ctx) => {
        execLog.push({ nodeId: ctx.node.id, access: ctx.access, prompt: ctx.prompt });
        if (ctx.node.id === "n_design") {
          return { output: "DESIGN_BLUEPRINT_42", botName: "Architect" };
        }
        if (ctx.node.id === "n_impl") {
          implCalls += 1;
          if (implCalls >= 2) {
            // Fix retry writes the marker file so Stop verification hook passes on retry!
            fs.writeFileSync(markerFile, "fixed", "utf8");
            return { output: "IMPL_FIXED_GREEN", botName: "Coder" };
          }
          return { output: "IMPL_INITIAL_DRAFT", botName: "Coder" };
        }
        return { output: "OK" };
      },
    });
    expect(runRes.ok).toBe(true);
    expect(runRes.run?.status).toBe("waiting_gate");
    expect(runRes.run?.outputs?.n_design).toBe("DESIGN_BLUEPRINT_42");
    expect(runRes.run?.outputs?.n_impl).toBe("IMPL_FIXED_GREEN");
    // n_impl called twice: initial + 1 Stop-hook fix retry
    expect(implCalls).toBe(2);
    expect(execLog[0]?.access).toBe("read");
    expect(execLog[1]?.access).toBe("write");
    expect(execLog[1]?.prompt).toContain("DESIGN_BLUEPRINT_42");
    expect(execLog[2]?.prompt).toContain("Stop Verification Hook Failed");

    // Resume after gate -> post_message interpolates both {{n_design.output}} and {{n_impl.output}}
    const resumed = await resumeWorkflowNetRun(srv.store, runRes.run!.id, {
      decision: "approve",
      comment: "ship",
    });
    expect(resumed.ok).toBe(true);
    expect(resumed.run?.status).toBe("completed");
    const threadMsgs = srv.store.getSnapshot().messagesByThread[runRes.run!.threadId] ?? [];
    expect(
      threadMsgs.some((m) => m.text.includes("设计=DESIGN_BLUEPRINT_42；实现=IMPL_FIXED_GREEN")),
    ).toBe(true);

    // 4d. Stop verification hook FAILS run cleanly when verifyCommand never passes
    const failingNet = createWorkflowNet(srv.store, {
      name: "Stop Hook 持续失败测试",
      kind: "run",
      nodes: [
        { id: "n1", type: "trigger", label: "启动", x: 60, y: 140, config: { triggerKind: "manual" } },
        {
          id: "n2",
          type: "agent",
          label: "无法通过验证的实现",
          x: 300,
          y: 140,
          config: {
            access: "write",
            instruction: "do broken thing",
            verifyCommand: "echo 'assertion failed' >&2; exit 1",
            maxVerifyRetries: 1,
          },
        },
      ],
      edges: [{ id: "e1", from: "n1", to: "n2" }],
    });
    let failAttempts = 0;
    const failedRun = await startWorkflowNetRun(srv.store, failingNet.net!.id, {
      executeAgentNode: async () => {
        failAttempts += 1;
        return { output: `attempt-${failAttempts}` };
      },
    });
    expect(failedRun.ok).toBe(true);
    expect(failedRun.run?.status).toBe("failed");
    expect(failedRun.run?.nodeStates.n2?.status).toBe("failed");
    expect(failedRun.run?.nodeStates.n2?.error).toContain("Stop verification failed");
    expect(failAttempts).toBe(2); // initial + 1 retry

    // 4e. POST /api/workflow-nets/distill extracts & persists a structured WorkflowNetDefinition from thread history
    const targetThreadId = runRes.run!.threadId;
    const distillRes = await api<{ ok: boolean; net: WorkflowNetDefinition }>(
      srv.baseUrl,
      "/api/workflow-nets/distill",
      {
        method: "POST",
        body: JSON.stringify({
          threadId: targetThreadId,
          name: "沉淀 · 标准研发交付流",
          hint: "包含并行 TDD 实现与审批终审",
        }),
      },
    );
    expect(distillRes.status).toBe(200);
    expect(distillRes.body.ok).toBe(true);
    expect(distillRes.body.net.name).toBe("沉淀 · 标准研发交付流");
    expect(distillRes.body.net.nodes.length).toBeGreaterThanOrEqual(3);
    expect(distillRes.body.net.nodes[0]?.type).toBe("trigger");
    expect(distillRes.body.net.edges.length).toBe(distillRes.body.net.nodes.length - 1);

    const listedAfterDistill = await api<{ ok: boolean; workflowNets: WorkflowNetDefinition[] }>(
      srv.baseUrl,
      "/api/workflow-nets",
    );
    expect(listedAfterDistill.body.workflowNets.some((n) => n.id === distillRes.body.net.id)).toBe(true);
  });

  // ── Deliverable 3 ──────────────────────────────────────────────────────────

  it("5. Bot native collaboration tools (dispatch_parallel_tasks, start_blind_review, start_task_loop, contact_member) + browser tools registered in tool-registry & collab-mcp-server", async () => {
    const srv = await startThreePaceServer({
      port: 0,
      dataDir: makeTempDir("3pace-v041-tools-"),
    });
    runningServers.push(srv);

    // Registered in TOOL_DESCRIPTORS
    const names = TOOL_DESCRIPTORS.map((t) => t.name);
    expect(names).toContain("dispatch_parallel_tasks");
    expect(names).toContain("start_blind_review");
    expect(names).toContain("start_task_loop");
    expect(names).toContain("contact_member");
    expect(names).toContain("browser_status");
    expect(names).toContain("browser_action");
    expect(names).toContain("browser_navigate");
    expect(names).toContain("browser_screenshot");

    // Create 2 bots & a group room
    const b1 = (
      await api<{ ok: boolean; bot: Bot }>(srv.baseUrl, "/api/bots", {
        method: "POST",
        body: JSON.stringify({ name: "AlphaBot", title: "Architect", engine: "claude", model: "claude-opus-4-6" }),
      })
    ).body.bot;
    const b2 = (
      await api<{ ok: boolean; bot: Bot }>(srv.baseUrl, "/api/bots", {
        method: "POST",
        body: JSON.stringify({ name: "BetaBot", title: "Engineer", engine: "codex", model: "gpt-5.4" }),
      })
    ).body.bot;
    const grp = (
      await api<{ ok: boolean; group: Group; threadId: string }>(srv.baseUrl, "/api/groups", {
        method: "POST",
        body: JSON.stringify({ name: "Collab Room", memberBotIds: [b1.id, b2.id] }),
      })
    ).body;

    // 5a. dispatch_parallel_tasks validates 2-5 count and creates tracked subtasks
    const badParallel = invokeRegisteredTool(srv.store, {
      tool: "dispatch_parallel_tasks",
      botId: b1.id,
      threadId: grp.threadId,
      args: { tasks: [{ title: "only one" }] },
    });
    expect(badParallel.ok).toBe(false);

    const parallelRes = invokeRegisteredTool(srv.store, {
      tool: "dispatch_parallel_tasks",
      botId: b1.id,
      threadId: grp.threadId,
      args: {
        title: "并行实现任务",
        tasks: [
          { title: "服务端接口", task: "实现 /api/foo", botName: "AlphaBot" },
          { title: "前端集成", task: "接入 UI 状态", botName: "BetaBot" },
        ],
      },
    });
    expect(parallelRes.ok).toBe(true);
    expect(parallelRes.data?.taskLineId).toBeTruthy();
    expect((parallelRes.data?.taskIds as string[])?.length).toBe(2);

    // 5b. start_blind_review launches independent blind comparison across 2+ room bots
    const blindRes = invokeRegisteredTool(srv.store, {
      tool: "start_blind_review",
      botId: b1.id,
      threadId: grp.threadId,
      args: {
        prompt: "对比 SQLite WAL 与 DuckDB 方案",
        botNames: ["AlphaBot", "BetaBot"],
      },
    });
    expect(blindRes.ok).toBe(true);
    expect(blindRes.data?.mode).toBe("blind");
    expect((blindRes.data?.participants as unknown[])?.length).toBe(2);

    // 5c. start_task_loop starts loop with goal, verifyCommand, maxRounds
    const loopRes = invokeRegisteredTool(srv.store, {
      tool: "start_task_loop",
      botId: b1.id,
      threadId: grp.threadId,
      args: {
        goal: "修复所有单测直到全绿",
        verifyCommand: "pnpm test",
        maxRounds: 4,
      },
    });
    expect(loopRes.ok).toBe(true);
    const loopObj = loopRes.data?.loop as { maxRounds?: number; verifyCommand?: string };
    expect(loopObj.maxRounds).toBe(4);
    expect(loopObj.verifyCommand).toBe("pnpm test");

    // 5d. contact_member sends targeted handoff by botName and rejects self-contact
    const selfContact = invokeRegisteredTool(srv.store, {
      tool: "contact_member",
      botId: b1.id,
      threadId: grp.threadId,
      args: { botName: "AlphaBot", message: "self ping" },
    });
    expect(selfContact.ok).toBe(false);

    const contactRes = invokeRegisteredTool(srv.store, {
      tool: "contact_member",
      botId: b1.id,
      threadId: grp.threadId,
      args: { botName: "BetaBot", message: "请帮忙检查下 PR 边界条件" },
    });
    expect(contactRes.ok).toBe(true);
    expect(contactRes.data?.targetBotId).toBe(b2.id);
    expect(contactRes.data?.targetBotName).toBe("BetaBot");
    expect(contactRes.data?.assignment).toBeTruthy();

    // 5e. Verify MCP stdio server (collab-mcp-server.mjs) lists all new tools via JSON-RPC tools/list
    const mcpTools = await new Promise<string[]>((resolve, reject) => {
      const child = execFile(process.execPath, [COLLAB_MCP_SERVER_PATH], { timeout: 5000 });
      let buf = "";
      child.stdout?.on("data", (chunk: Buffer) => {
        buf += chunk.toString("utf8");
        const lines = buf.split("\n").filter((l) => l.trim());
        for (const line of lines) {
          try {
            const parsed = JSON.parse(line) as { id?: number; result?: { tools?: Array<{ name: string }> } };
            if (parsed.id === 1 && Array.isArray(parsed.result?.tools)) {
              child.kill();
              resolve(parsed.result.tools.map((t) => t.name));
            }
          } catch {
            // wait for complete line
          }
        }
      });
      child.on("error", reject);
      child.stdin?.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} })}\n`);
    });
    expect(mcpTools).toContain("dispatch_parallel_tasks");
    expect(mcpTools).toContain("start_blind_review");
    expect(mcpTools).toContain("start_task_loop");
    expect(mcpTools).toContain("contact_member");
    expect(mcpTools).toContain("browser_status");
    expect(mcpTools).toContain("browser_navigate");
    expect(mcpTools).toContain("browser_screenshot");
    expect(mcpTools).toContain("browser_action");
  });

  // ── Deliverable 4 ──────────────────────────────────────────────────────────

  it("6. Room-scoped multi-profile browser registry + detach/dock_background/open_system_chrome + Electron Bridge Proxy", async () => {
    const tmpDir = makeTempDir("3pace-v041-browser-");
    process.env.THREE_PACE_BROWSER_PROFILES_PATH = path.join(tmpDir, "browser-profiles.json");
    delete process.env.THREE_PACE_ELECTRON_BRIDGE_URL;
    delete process.env.THREE_PACE_ELECTRON_BRIDGE_TOKEN;

    const srv = await startThreePaceServer({ port: 0, dataDir: tmpDir });
    runningServers.push(srv);

    // 6a. Fallback mode: built-in "default" profile shared across all rooms by default
    const profRoomA = await api<BrowserProfilesResponse>(
      srv.baseUrl,
      "/api/browser/profiles?roomId=room_alpha",
    );
    expect(profRoomA.status).toBe(200);
    expect(profRoomA.body.ok).toBe(true);
    expect(profRoomA.body.profileId).toBe("default");
    expect(profRoomA.body.profiles.some((p) => p.id === "default" && p.builtIn === true)).toBe(true);

    // Create a new profile via POST /api/browser/profiles and bind to room_beta only
    const createdProf = await api<BrowserProfilesResponse>(srv.baseUrl, "/api/browser/profiles", {
      method: "POST",
      body: JSON.stringify({ name: "工作账号", roomId: "room_beta", activate: true }),
    });
    expect(createdProf.status).toBe(200);
    expect(createdProf.body.ok).toBe(true);
    const workProfileId = createdProf.body.profile!.id;
    expect(createdProf.body.profileId).toBe(workProfileId);

    // room_alpha still uses "default" while room_beta uses workProfileId, and registry is persisted to disk!
    const statusAlpha = await api<LiveBrowserStatusResponse>(
      srv.baseUrl,
      "/api/browser/status?roomId=room_alpha",
    );
    const statusBeta = await api<LiveBrowserStatusResponse>(
      srv.baseUrl,
      "/api/browser/status?roomId=room_beta",
    );
    expect(statusAlpha.body.profileId).toBe("default");
    expect(statusBeta.body.profileId).toBe(workProfileId);
    expect(fs.existsSync(process.env.THREE_PACE_BROWSER_PROFILES_PATH)).toBe(true);

    // set_profile, detach (and popout alias), dock_background, open_system_chrome work cleanly
    const detachRes = await api<LiveBrowserStatusResponse>(srv.baseUrl, "/api/browser/action", {
      method: "POST",
      body: JSON.stringify({ roomId: "room_alpha", action: "popout", botName: "Scout" }),
    });
    expect(detachRes.status).toBe(200);
    expect(detachRes.body.detached).toBe(true);
    expect(detachRes.body.activeBotName).toBe("Scout");

    const dockRes = await api<LiveBrowserStatusResponse>(srv.baseUrl, "/api/browser/action", {
      method: "POST",
      body: JSON.stringify({ roomId: "room_alpha", action: "dock_background" }),
    });
    expect(dockRes.status).toBe(200);
    expect(dockRes.body.detached).toBe(false);

    const openSysRes = await api<LiveBrowserStatusResponse>(srv.baseUrl, "/api/browser/action", {
      method: "POST",
      body: JSON.stringify({
        roomId: "room_alpha",
        action: "open_system_chrome",
        url: "https://example.com",
      }),
    });
    expect(openSysRes.status).toBe(200);
    expect(openSysRes.body.ok).toBe(true);

    // 6b. Electron Bridge Proxy: proxies /api/browser/* -> ${bridgeUrl}/browser/* with X-ThreePace-Bridge-Token
    const bridgeRequests: Array<{
      method: string;
      url: string;
      tokenHeader: string | undefined;
      authHeader: string | undefined;
      body: Record<string, unknown> | null;
    }> = [];

    const mockBridge = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        const rawBody = Buffer.concat(chunks).toString("utf8");
        const parsedBody = rawBody ? (JSON.parse(rawBody) as Record<string, unknown>) : null;
        bridgeRequests.push({
          method: req.method || "GET",
          url: req.url || "/",
          tokenHeader: req.headers["x-threepace-bridge-token"] as string | undefined,
          authHeader: req.headers.authorization,
          body: parsedBody,
        });
        res.writeHead(200, { "Content-Type": "application/json" });
        if ((req.url || "").startsWith("/browser/screenshot") || (req.url || "").startsWith("/browser-webview/screenshot")) {
          res.end(
            JSON.stringify({
              ok: true,
              attached: true,
              dataUrl: "data:image/jpeg;base64,AAAA",
              width: 1280,
              height: 800,
              url: "https://bridge.example.com",
              title: "Bridge Page",
              roomId: "room_bridge",
              profileId: "default",
            }),
          );
          return;
        }
        if ((req.url || "").startsWith("/browser/profiles")) {
          res.end(
            JSON.stringify({
              ok: true,
              roomId: "room_bridge",
              profileId: "default",
              profiles: [{ id: "default", name: "默认", builtIn: true }],
            }),
          );
          return;
        }
        res.end(
          JSON.stringify({
            ok: true,
            attached: true,
            running: true,
            url: (parsedBody?.url as string) || "https://bridge.example.com",
            title: "Electron Live Browser",
            tabs: [
              {
                id: "tab_1",
                title: "Electron Live Browser",
                url: (parsedBody?.url as string) || "https://bridge.example.com",
                active: true,
                botName: (parsedBody?.botName as string) || null,
              },
            ],
            roomId: (parsedBody?.roomId as string) || "room_bridge",
            profileId: "default",
            detached: parsedBody?.action === "detach",
            activeBotName: (parsedBody?.botName as string) || null,
            backend: "electron",
          }),
        );
      });
    });
    extraHttpServers.push(mockBridge);
    await new Promise<void>((resolve) => mockBridge.listen(0, "127.0.0.1", () => resolve()));
    const bridgePort = (mockBridge.address() as AddressInfo).port;
    process.env.THREE_PACE_ELECTRON_BRIDGE_URL = `http://127.0.0.1:${bridgePort}`;
    process.env.THREE_PACE_ELECTRON_BRIDGE_TOKEN = "secret-bridge-token-v041";

    const bridgedStatus = await api<LiveBrowserStatusResponse>(
      srv.baseUrl,
      "/api/browser/status?roomId=room_bridge",
    );
    expect(bridgedStatus.status).toBe(200);
    expect(bridgedStatus.body.backend).toBe("electron");
    expect(bridgeRequests[0]?.url).toBe("/browser-webview/status?roomId=room_bridge");
    expect(bridgeRequests[0]?.tokenHeader).toBe("secret-bridge-token-v041");
    expect(bridgeRequests[0]?.authHeader).toBe("Bearer secret-bridge-token-v041");

    const bridgedNav = await api<LiveBrowserStatusResponse>(srv.baseUrl, "/api/browser/navigate", {
      method: "POST",
      body: JSON.stringify({
        roomId: "room_bridge",
        url: "https://news.ycombinator.com/",
        botName: "ResearchBot",
      }),
    });
    expect(bridgedNav.status).toBe(200);
    expect(bridgedNav.body.backend).toBe("electron");
    expect(bridgeRequests[1]?.url).toBe("/browser-webview/navigate");
    expect(bridgeRequests[1]?.body).toMatchObject({
      roomId: "room_bridge",
      url: "https://news.ycombinator.com/",
      botName: "ResearchBot",
    });

    const bridgedShot = await api<LiveBrowserScreenshotResponse>(
      srv.baseUrl,
      "/api/browser/screenshot?roomId=room_bridge&format=jpeg&quality=80",
    );
    expect(bridgedShot.status).toBe(200);
    expect(bridgedShot.body.ok).toBe(true);
    expect(bridgedShot.body.dataUrl).toBe("data:image/jpeg;base64,AAAA");

    // Verify browser tool passes roomId & botName cleanly through invokeBrowserToolAsync -> Electron bridge!
    const bot = srv.store.mutate("add_browser_bot", (snap) => {
      const b: Bot = {
        id: "bot_browser_test",
        name: "BrowserAgent",
        title: "Web",
        ownerId: snap.me.id,
        ownerName: snap.me.name,
        ownerDeviceName: snap.me.deviceName,
        engine: "claude",
        model: "claude-sonnet-4-5",
        memoryGeneral: "",
        memoryOwnerPrivate: "",
        systemPrompt: "",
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
        dmThreadId: "thr_browser_agent",
        createdAt: Date.now(),
      };
      snap.bots.push(b);
      return b;
    });

    const toolNav = await invokeBrowserToolAsync(srv.store, {
      tool: "browser_navigate",
      botId: bot.id,
      threadId: "room_tool_test",
      args: { url: "https://docs.example.com/" },
    });
    expect(toolNav.ok).toBe(true);
    const lastReq = bridgeRequests[bridgeRequests.length - 1];
    expect(lastReq?.url).toBe("/browser-webview/navigate");
    expect(lastReq?.body).toMatchObject({
      roomId: "room_tool_test",
      botName: "BrowserAgent",
      url: "https://docs.example.com/",
    });
  });

  // ── v0.4.1 Audit Remediation Regressions ───────────────────────────────────

  it("7. Synchronous one-shot greenlight consumption blocks concurrent turn leak & DM ignores spoofed client oneShotWriteUnlocked", async () => {
    const srv = await startThreePaceServer({
      port: 0,
      dataDir: makeTempDir("3pace-v041-concurrent-greenlight-"),
    });
    runningServers.push(srv);

    const bot = (
      await api<{ ok: boolean; bot: Bot }>(srv.baseUrl, "/api/bots", {
        method: "POST",
        body: JSON.stringify({
          name: "GuardBot",
          title: "Lead",
          engine: "claude",
          model: "claude-sonnet-4-5",
        }),
      })
    ).body.bot;

    const grp = (
      await api<{ ok: boolean; group: Group; threadId: string }>(srv.baseUrl, "/api/groups", {
        method: "POST",
        body: JSON.stringify({
          name: "并发放行测试群",
          memberBotIds: [bot.id],
          discussionState: { enabled: true, style: "free" },
        }),
      })
    ).body;

    // Unlock one-shot greenlight via server API
    const gl = await api<{ ok: boolean; discussionState: DiscussionChannelState }>(
      srv.baseUrl,
      `/api/threads/${encodeURIComponent(grp.threadId)}/greenlight`,
      { method: "POST", body: JSON.stringify({}) },
    );
    expect(gl.status).toBe(200);
    expect(gl.body.discussionState.oneShotWriteUnlocked).toBe(true);

    // Turn 1 stays in-flight (gated by releaseTurn1) while Turn 2 is posted concurrently!
    let releaseTurn1!: () => void;
    const turn1Gate = new Promise<void>((resolve) => {
      releaseTurn1 = resolve;
    });
    const observed: Array<{ text: string; readOnly?: boolean }> = [];
    let callIdx = 0;
    const blockingRunner = async (ctx: {
      bot: Bot;
      threadId: string;
      signal: AbortSignal;
      onDelta: (d: string) => void;
      userPrompt: string;
      systemContext: string;
      readOnly?: boolean;
    }) => {
      const idx = ++callIdx;
      observed.push({ text: ctx.userPrompt, readOnly: ctx.readOnly });
      if (idx === 1) {
        await turn1Gate;
      }
      return `turn-${idx}`;
    };

    // Dispatch Turn 1 -> MUST synchronously consume oneShotWriteUnlocked immediately
    postThreadMessage(srv.store, grp.threadId, { text: "执行第一步" }, { customRunner: blockingRunner });
    const grpAfterTurn1Dispatch = srv.store.getSnapshot().groups.find((g) => g.id === grp.group.id);
    expect(grpAfterTurn1Dispatch?.discussionState?.enabled).toBe(true);
    expect(grpAfterTurn1Dispatch?.discussionState?.oneShotWriteUnlocked).toBe(false);
    expect(grpAfterTurn1Dispatch?.discussionState?.unlockedAt).toBeNull();

    // Dispatch Turn 2 BEFORE Turn 1 finishes (even with spoofed oneShotWriteUnlocked: true!)
    postThreadMessage(
      srv.store,
      grp.threadId,
      {
        text: "趁第一个还没完偷偷再改一个文件",
        discussion: { enabled: true, style: "free", oneShotWriteUnlocked: true },
      },
      { customRunner: blockingRunner },
    );

    await waitFor(() => observed.length >= 1);
    releaseTurn1();
    await waitFor(() => observed.length === 2);

    expect(observed[0]?.readOnly).toBe(false);
    expect(observed[1]?.readOnly).toBe(true);

    // Let the group turns fully settle so the DM turn runs on the worker session (not the
    // busy-elsewhere Front-Desk path, which is always read-only and would mask the assertion).
    await waitFor(() => {
      const b = srv.store.getSnapshot().bots.find((x) => x.id === bot.id);
      return Boolean(b && !b.busy);
    });

    // DM thread: client-spoofed discussion.oneShotWriteUnlocked === true MUST be ignored!
    const dmThreadId = bot.dmThreadId;
    // Worker turns only; since v0.6.1 a message arriving while the DM Bot's worker is busy also spawns a
    // read-only Front-Desk fast reply (sessionRole: "front"), tracked separately below.
    const dmObserved: Array<{ readOnly?: boolean }> = [];
    const dmFrontObserved: Array<{ readOnly?: boolean }> = [];
    const dmRunner = async (ctx: {
      bot: Bot;
      threadId: string;
      signal: AbortSignal;
      onDelta: (d: string) => void;
      userPrompt: string;
      systemContext: string;
      readOnly?: boolean;
      sessionRole?: "worker" | "front";
    }) => {
      if (ctx.sessionRole === "front") {
        dmFrontObserved.push({ readOnly: ctx.readOnly });
      } else {
        dmObserved.push({ readOnly: ctx.readOnly });
      }
      return "dm-ack";
    };

    postThreadMessage(
      srv.store,
      dmThreadId,
      {
        text: "帮我直接改代码",
        discussion: { enabled: true, style: "free", oneShotWriteUnlocked: true },
      },
      { customRunner: dmRunner },
    );
    await waitFor(() => dmObserved.length === 1);
    expect(dmObserved[0]?.readOnly).toBe(true);

    // Server-persisted DM greenlight unlocks exactly ONE turn and clears synchronously
    const dmGl = await api<{ ok: boolean; discussionState: DiscussionChannelState }>(
      srv.baseUrl,
      `/api/threads/${encodeURIComponent(dmThreadId)}/greenlight`,
      { method: "POST", body: JSON.stringify({}) },
    );
    expect(dmGl.status).toBe(200);
    expect(dmGl.body.discussionState.oneShotWriteUnlocked).toBe(true);

    postThreadMessage(
      srv.store,
      dmThreadId,
      { text: "请落盘刚才的修改" },
      { customRunner: dmRunner },
    );
    postThreadMessage(
      srv.store,
      dmThreadId,
      { text: "顺便再改一下配置" },
      { customRunner: dmRunner },
    );
    await waitFor(() => dmObserved.length === 3);
    expect(dmObserved[1]?.readOnly).toBe(false);
    expect(dmObserved[2]?.readOnly).toBe(true);
    // Any Front-Desk fast replies are always read-only and never consume/leak the greenlight
    expect(dmFrontObserved.every((o) => o.readOnly === true)).toBe(true);
  });

  it("8. Workflow Net loop node with maxRounds === 1 executes agent repair and passes on re-verify", async () => {
    const tmpDir = makeTempDir("3pace-v041-loop-max1-");
    const srv = await startThreePaceServer({ port: 0, dataDir: tmpDir });
    runningServers.push(srv);

    const markerFile = path.join(tmpDir, "loop-fixed.flag");
    const created = createWorkflowNet(srv.store, {
      name: "Loop maxRounds=1 修复验证",
      kind: "run",
      nodes: [
        { id: "n_trig", type: "trigger", label: "启动", x: 60, y: 120, config: { triggerKind: "manual" } },
        {
          id: "n_loop",
          type: "loop",
          label: "单轮攻坚修复",
          x: 320,
          y: 120,
          config: {
            access: "write",
            maxRounds: 1,
            instruction: "修复缺失的标记文件",
            verifyCommand: `test -f "${markerFile}"`,
          },
        },
      ],
      edges: [{ id: "e1", from: "n_trig", to: "n_loop" }],
    });
    expect(created.ok).toBe(true);

    let repairCalls = 0;
    const res = await startWorkflowNetRun(srv.store, created.net!.id, {
      executeAgentNode: async () => {
        repairCalls += 1;
        fs.writeFileSync(markerFile, "repaired", "utf8");
        return { output: "created marker file" };
      },
    });
    expect(res.ok).toBe(true);
    expect(repairCalls).toBe(1);
    expect(res.run?.status).toBe("completed");
    expect(res.run?.nodeStates.n_loop?.status).toBe("done");
    expect(res.run?.outputs?.n_loop).toContain("Round 1 fix:");
    expect(res.run?.outputs?.n_loop).toContain("Round 1 verify: exit=0");
  });

  it("9. Unified default roomId === 'default' in live-browser.ts & explicit roomId + tabId forwarding to Electron bridge", async () => {
    const tmpDir = makeTempDir("3pace-v041-default-room-");
    process.env.THREE_PACE_BROWSER_PROFILES_PATH = path.join(tmpDir, "browser-profiles.json");
    delete process.env.THREE_PACE_ELECTRON_BRIDGE_URL;
    delete process.env.THREE_PACE_ELECTRON_BRIDGE_TOKEN;

    const srv = await startThreePaceServer({ port: 0, dataDir: tmpDir });
    runningServers.push(srv);

    // Without Electron bridge, omitting roomId defaults to "default" (not "global")
    const fallbackStatus = await api<LiveBrowserStatusResponse>(srv.baseUrl, "/api/browser/status");
    expect(fallbackStatus.status).toBe(200);
    expect(fallbackStatus.body.roomId).toBe("default");

    const fallbackProfiles = await api<BrowserProfilesResponse>(srv.baseUrl, "/api/browser/profiles");
    expect(fallbackProfiles.status).toBe(200);
    expect(fallbackProfiles.body.roomId).toBe("default");

    // With Electron bridge, every call explicitly passes roomId ("default" when omitted) and /navigate forwards tabId
    const seen: Array<{ method: string; url: string; body: Record<string, unknown> | null }> = [];
    const mockBridge = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        const raw = Buffer.concat(chunks).toString("utf8");
        const parsed = raw ? (JSON.parse(raw) as Record<string, unknown>) : null;
        seen.push({ method: req.method || "GET", url: req.url || "/", body: parsed });
        res.writeHead(200, { "Content-Type": "application/json" });
        if ((req.url || "").startsWith("/browser/stop")) {
          res.end(JSON.stringify({ ok: true, stopped: true, roomId: parsed?.roomId || "default" }));
          return;
        }
        if ((req.url || "").startsWith("/browser/screenshot") || (req.url || "").startsWith("/browser-webview/screenshot")) {
          res.end(JSON.stringify({ ok: true, attached: true, dataUrl: "data:image/jpeg;base64,AA", roomId: "default" }));
          return;
        }
        if ((req.url || "").startsWith("/browser/profiles")) {
          res.end(
            JSON.stringify({
              ok: true,
              roomId: "default",
              profileId: "default",
              profiles: [{ id: "default", name: "默认", builtIn: true }],
            }),
          );
          return;
        }
        res.end(
          JSON.stringify({
            ok: true,
            attached: true,
            running: true,
            url: (parsed?.url as string) || "https://example.com/",
            title: "Example",
            tabs: [],
            roomId: (parsed?.roomId as string) || "default",
            profileId: "default",
            backend: "electron",
          }),
        );
      });
    });
    extraHttpServers.push(mockBridge);
    await new Promise<void>((resolve) => mockBridge.listen(0, "127.0.0.1", () => resolve()));
    const port = (mockBridge.address() as AddressInfo).port;
    process.env.THREE_PACE_ELECTRON_BRIDGE_URL = `http://127.0.0.1:${port}`;
    process.env.THREE_PACE_ELECTRON_BRIDGE_TOKEN = "tok-default-room";

    await api(srv.baseUrl, "/api/browser/status");
    await api(srv.baseUrl, "/api/browser/profiles");
    await api(srv.baseUrl, "/api/browser/screenshot");
    await api(srv.baseUrl, "/api/browser/profiles", {
      method: "POST",
      body: JSON.stringify({ name: "默认房间测试" }),
    });
    await api(srv.baseUrl, "/api/browser/navigate", {
      method: "POST",
      body: JSON.stringify({ url: "https://example.com/", tabId: "tab-42", botName: "NavBot" }),
    });
    await api(srv.baseUrl, "/api/browser/stop", {
      method: "POST",
      body: JSON.stringify({}),
    });

    expect(seen[0]?.url).toBe("/browser-webview/status?roomId=default");
    expect(seen[1]?.url).toBe("/browser/profiles?roomId=default");
    expect(seen[2]?.url).toContain("roomId=default");
    expect(seen[3]?.url).toBe("/browser/profiles");
    expect(seen[3]?.body).toMatchObject({ name: "默认房间测试", roomId: "default" });
    expect(seen[4]?.url).toBe("/browser-webview/navigate");
    expect(seen[4]?.body).toMatchObject({
      roomId: "default",
      url: "https://example.com/",
      tabId: "tab-42",
      botName: "NavBot",
    });
    expect(seen[5]?.url).toBe("/browser/stop");
    expect(seen[5]?.body).toMatchObject({ roomId: "default" });
  });
});
