import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Bot, Message, SkillItem } from "@3pace/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ThreePaceStore } from "../db.ts";
import { postThreadMessage } from "../chat-engine.ts";
import { normalizeMessagePostBody } from "../routes.ts";
import { resolveTurnWorkflowSnapshot } from "../ai/runner.ts";
import {
  buildCompiledWorkflowPrompt,
  patchProposedWorkflow,
  proposeWorkflow,
  startProposedWorkflow,
} from "../runtime/workflow-compiler.ts";
import { startEphemeralWorkflowNetRun } from "../runtime/workflow-net.ts";

function seedBotAndThread(store: ThreePaceStore): {
  bot: Bot;
  dmThreadId: string;
  groupThreadId: string;
} {
  const now = Date.now();
  const bot: Bot = {
    id: "bot_v075_lead",
    name: "Nova",
    title: "Lead Architect",
    ownerId: "me",
    ownerName: "Jasper",
    ownerDeviceName: "Mac",
    dmThreadId: "thr_dm_bot_v075_lead",
    engine: "claude",
    model: "claude-sonnet-4-6",
    memoryGeneral: "",
    memoryOwnerPrivate: "",
    systemPrompt: "Test lead bot",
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
    createdAt: now,
  };
  const groupThreadId = "thr_grp_v075";
  store.mutate("seed_v075", (snap) => {
    snap.me.assistantBotId = bot.id;
    snap.bots.push(bot);
    snap.threads.push(
      {
        id: bot.dmThreadId,
        kind: "bot_dm",
        title: bot.name,
        targetId: bot.id,
        pinned: false,
        hidden: false,
        unreadCount: 0,
        lastMessageAt: now,
        lastMessagePreview: "",
      },
      {
        id: groupThreadId,
        kind: "group",
        title: "Workflow v2 群",
        targetId: "grp_v075",
        pinned: false,
        hidden: false,
        unreadCount: 0,
        lastMessageAt: now,
        lastMessagePreview: "",
      },
    );
    snap.groups.push({
      id: "grp_v075",
      name: "Workflow v2 群",
      threadId: groupThreadId,
      memberFriendIds: [],
      memberBotIds: [bot.id],
      defaultResponder: { kind: "bot", botId: bot.id },
      approvalPolicy: "strict",
      discussionState: { enabled: true, style: "free" },
      createdAt: now,
      updatedAt: now,
    });
    snap.messagesByThread[bot.dmThreadId] = [];
    snap.messagesByThread[groupThreadId] = [];
  });
  return { bot, dmThreadId: bot.dmThreadId, groupThreadId };
}

describe("v0.7.5 Track A: Workflow Net v2, 4-Tier Security, True Skill Injection & Bug Fixes", () => {
  let tmpDir: string;
  let store: ThreePaceStore;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "3pace-v075-wfv2-"));
    store = new ThreePaceStore(tmpDir);
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("1. supports 4-tier permissionMode normalization (discuss / review_each / default / full_auto + backward-compat approval)", () => {
    const { groupThreadId } = seedBotAndThread(store);

    expect(normalizeMessagePostBody({ text: "hi", permissionMode: "discuss" }).permissionMode).toBe("discuss");
    expect(normalizeMessagePostBody({ text: "hi", permissionMode: "review_each" }).permissionMode).toBe("review_each");
    expect(normalizeMessagePostBody({ text: "hi", permissionMode: "default" }).permissionMode).toBe("default");
    expect(normalizeMessagePostBody({ text: "hi", permissionMode: "full_auto" }).permissionMode).toBe("full_auto");
    expect(normalizeMessagePostBody({ text: "hi", permissionMode: "approval" }).permissionMode).toBe("approval");
    expect(normalizeMessagePostBody({ text: "hi", permissionMode: "invalid_mode" }).permissionMode).toBeUndefined();

    const snap = store.getSnapshot();
    expect(resolveTurnWorkflowSnapshot(snap, groupThreadId, { permissionMode: "discuss" }).workflowTopMode).toBe(
      "discuss",
    );
    expect(resolveTurnWorkflowSnapshot(snap, groupThreadId, { permissionMode: "review_each" }).approvalMode).toBe(
      "on",
    );
    expect(resolveTurnWorkflowSnapshot(snap, groupThreadId, { permissionMode: "default" }).approvalMode).toBe("on");
    expect(resolveTurnWorkflowSnapshot(snap, groupThreadId, { permissionMode: "approval" }).approvalMode).toBe("on");
    expect(resolveTurnWorkflowSnapshot(snap, groupThreadId, { permissionMode: "full_auto" }).approvalMode).toBe("off");
  });

  it("2. triggers startProposedWorkflow in-place on natural-language '开工' in discuss mode without spawning a redundant read-only turn", () => {
    const { bot, groupThreadId } = seedBotAndThread(store);

    const proposed = proposeWorkflow(store, {
      threadId: groupThreadId,
      botId: bot.id,
      spec: {
        mode: "solo",
        title: "落地 v2 安全策略",
        summary: "分两步完成类型与运行时接入",
        steps: [
          { title: "扩展类型定义", instruction: "在 models.ts 中新增字段" },
          { title: "补齐单元测试", instruction: "验证所有分支行为" },
        ],
      },
    });
    expect(proposed.ok).toBe(true);
    expect(proposed.liveTaskCard?.phase).toBe("proposed");

    let aiRunnerCalled = false;
    const res = postThreadMessage(
      store,
      groupThreadId,
      { text: "开工！", permissionMode: "discuss" },
      {
        customRunner: async () => {
          aiRunnerCalled = true;
          return "should not run";
        },
      },
    );
    expect(res.ok).toBe(true);
    expect(aiRunnerCalled).toBe(false);

    const snap = store.getSnapshot();
    const tl = (snap.taskLines ?? []).find((t) => t.id === proposed.taskLineId);
    expect(tl?.status).toBe("running");
    expect(tl?.liveTaskCard?.phase).toBe("running");
    expect(tl?.liveTaskCard?.steps?.[0]?.status).toBe("running");
    expect(tl?.liveTaskCard?.steps?.[1]?.status).toBe("pending");
  });

  it("3. injects actual skill contentMd and v2 lifecycle directives into compiled worker prompt", () => {
    const { bot } = seedBotAndThread(store);
    const tddSkill: SkillItem = {
      id: "sk_tdd_master",
      name: "Strict TDD Playbook",
      slug: "strict-tdd",
      description: "Red-Green-Refactor discipline",
      version: "1.0.0",
      author: "3pace",
      installed: true,
      contentMd: "# Strict TDD Rules\n1. Always write a failing test before implementation.\n2. Keep commits minimal.",
      updatedAt: Date.now(),
    };
    store.mutate("add_skill_v075", (snap) => {
      snap.skills.push(tddSkill);
    });

    const prompt = buildCompiledWorkflowPrompt(
      {
        mode: "solo",
        title: "TDD 改造任务",
        planMode: "design",
        executeMode: "tdd",
        verifyMode: "independent",
        verifyModel: "gpt-5.4",
        verifyBotName: "Auditor",
        blindDecisionMode: "ai_auto",
        maxRetries: 3,
        skills: ["strict-tdd"],
        steps: [
          {
            title: "核心模块实现",
            instruction: "实现状态机核心逻辑",
            skills: ["strict-tdd"],
          },
        ],
      },
      store,
      bot,
    );

    expect(prompt).toContain("[Injected Skill: Strict TDD Playbook (strict-tdd)]");
    expect(prompt).toContain("Always write a failing test before implementation.");
    expect(prompt).toContain("[Plan Mode: design]");
    expect(prompt).toContain("[Execute Mode: tdd]");
    expect(prompt).toContain("[Verify Mode: independent (bot=Auditor, model=gpt-5.4)]");
    expect(prompt).toContain("[Blind Decision Mode: ai_auto]");
    expect(prompt).toContain("[Max Retries: 3]");
  });

  it("4. preserves all v2 fields (model/effort/blindDecisionMode/executeMode/verifyMode/maxRetries/skills/waves) across patchProposedWorkflow", () => {
    const { bot, dmThreadId } = seedBotAndThread(store);

    const proposed = proposeWorkflow(store, {
      threadId: dmThreadId,
      botId: bot.id,
      spec: {
        mode: "parallel",
        title: "初始方案",
        blindDecisionMode: "user_pick",
        planMode: "design",
        executeMode: "tdd",
        verifyMode: "independent",
        verifyModel: "claude-opus-4-6",
        verifyBotName: "Reviewer",
        maxRetries: 4,
        skills: ["strict-tdd"],
        steps: [
          {
            title: "服务端实现",
            instruction: "写后端代码",
            model: "gpt-5.4",
            effort: "high",
            targetBotName: "Nova",
            skills: ["strict-tdd"],
            executeMode: "tdd",
          },
        ],
      },
    });
    expect(proposed.ok).toBe(true);

    const patched = patchProposedWorkflow(store, proposed.taskLineId!, {
      title: "修改后的标题",
      summary: "仅改标题和摘要，不能丢任何 v2 字段",
    });
    expect(patched.ok).toBe(true);
    const nextSpec = patched.proposedWorkflow!;
    expect(nextSpec.title).toBe("修改后的标题");
    expect(nextSpec.blindDecisionMode).toBe("user_pick");
    expect(nextSpec.planMode).toBe("design");
    expect(nextSpec.executeMode).toBe("tdd");
    expect(nextSpec.verifyMode).toBe("independent");
    expect(nextSpec.verifyModel).toBe("claude-opus-4-6");
    expect(nextSpec.verifyBotName).toBe("Reviewer");
    expect(nextSpec.maxRetries).toBe(4);
    expect(nextSpec.skills).toEqual(["strict-tdd"]);
    expect(nextSpec.steps[0]?.model).toBe("gpt-5.4");
    expect(nextSpec.steps[0]?.effort).toBe("high");
    expect(nextSpec.steps[0]?.targetBotName).toBe("Nova");
    expect(nextSpec.steps[0]?.skills).toEqual(["strict-tdd"]);
    expect(nextSpec.steps[0]?.executeMode).toBe("tdd");
  });

  it("5. attaches proposal liveTaskCard onto lead bot's recent reply bubble (single-bubble) and settles solo steps to done on completion", async () => {
    const { bot, dmThreadId } = seedBotAndThread(store);
    const now = Date.now();
    const existingReplyId = "msg_existing_discussion_reply";
    store.mutate("seed_discussion_reply", (snap) => {
      const replyMsg: Message = {
        id: existingReplyId,
        threadId: dmThreadId,
        role: "bot",
        senderBotId: bot.id,
        senderName: bot.name,
        kind: "text",
        text: "我已经整理好了完整实施方案，请确认后开工。",
        createdAt: now - 5_000,
      };
      (snap.messagesByThread[dmThreadId] ??= []).push(replyMsg);
    });

    const proposed = proposeWorkflow(store, {
      threadId: dmThreadId,
      botId: bot.id,
      spec: {
        mode: "solo",
        title: "单气泡提案验证",
        steps: [
          { title: "步骤一", instruction: "执行核心修改" },
          { title: "步骤二", instruction: "完成自测" },
        ],
      },
    });

    expect(proposed.ok).toBe(true);
    expect(proposed.cardMessageId).toBe(existingReplyId);
    const msgsAfterPropose = store.getSnapshot().messagesByThread[dmThreadId] ?? [];
    expect(msgsAfterPropose.length).toBe(1);
    expect(msgsAfterPropose[0]?.id).toBe(existingReplyId);
    expect(msgsAfterPropose[0]?.text).toBe("我已经整理好了完整实施方案，请确认后开工。");
    expect(msgsAfterPropose[0]?.liveTaskCard?.phase).toBe("proposed");

    const started = startProposedWorkflow(store, proposed.taskLineId!, {
      triggerAsync: true,
      leadCustomRunner: async ({ onDelta }) => {
        onDelta("全部步骤已完成。");
        return "全部步骤已完成。";
      },
    });
    expect(started.ok).toBe(true);
    expect(started.liveTaskCard?.steps?.[0]?.status).toBe("running");

    // Wait for async runner to settle
    await new Promise((r) => setTimeout(r, 80));

    const snapAfter = store.getSnapshot();
    const settledTl = (snapAfter.taskLines ?? []).find((t) => t.id === proposed.taskLineId);
    expect(settledTl?.status).toBe("done");
    expect(settledTl?.liveTaskCard?.phase).toBe("completed");
    expect(settledTl?.liveTaskCard?.steps?.every((s) => s.status === "done")).toBe(true);
    expect(settledTl?.steps.every((s) => s.status === "done")).toBe(true);
  });

  it("6. executes parallel ephemeral workflow-net branches even when edges omit trigger, fails when 0 branches succeed, and sweeps empty shell bubbles", async () => {
    const { bot, dmThreadId } = seedBotAndThread(store);
    const now = Date.now();
    // Seed an empty orphaned shell bot message as if a bot called a workflow tool without text
    store.mutate("seed_empty_shell", (snap) => {
      (snap.messagesByThread[dmThreadId] ??= []).push({
        id: "msg_empty_shell",
        threadId: dmThreadId,
        role: "bot",
        senderBotId: bot.id,
        senderName: bot.name,
        kind: "text",
        text: "",
        createdAt: now,
      });
    });

    const executedBranches: string[] = [];
    const res = await startEphemeralWorkflowNetRun(
      store,
      {
        name: "并行测试流",
        threadId: dmThreadId,
        initiatorBotId: bot.id,
        nodes: [
          {
            id: "n_parallel",
            type: "parallel",
            label: "双路并行",
            config: {
              branches: [
                { id: "b1", label: "分支 A", instruction: "写文件 A" },
                { id: "b2", label: "分支 B", instruction: "写文件 B" },
              ],
            },
          },
          {
            id: "n_review",
            type: "agent",
            label: "汇总验收",
            config: { instruction: "验收并行结果" },
          },
        ],
        // Intentionally supply edge between n_parallel -> n_review WITHOUT a trigger node!
        edges: [{ id: "e_1", from: "n_parallel", to: "n_review" }],
      },
      {
        threadId: dmThreadId,
        initiatorBotId: bot.id,
        dryRun: false,
        executeAgentNode: async (ctx) => {
          if (ctx.branch) executedBranches.push(ctx.branch.id);
          return { output: `OK:${ctx.branch?.id ?? ctx.node.id}`, botName: bot.name };
        },
      },
    );

    expect(res.ok).toBe(true);
    expect(res.run?.status).toBe("completed");
    expect(executedBranches.sort()).toEqual(["b1", "b2"]);
    expect(res.run?.outputs?.["__branchStatus:n_parallel:b1"]).toBe("done");
    expect(res.run?.outputs?.["__branchStatus:n_parallel:b2"]).toBe("done");

    // Empty orphaned shell bubble should have been swept!
    const msgs = store.getSnapshot().messagesByThread[dmThreadId] ?? [];
    expect(msgs.some((m) => m.id === "msg_empty_shell")).toBe(false);

    // Now verify 0 succeeded branches NEVER marks run as completed!
    const failedRes = await startEphemeralWorkflowNetRun(
      store,
      {
        name: "全失败并行流",
        threadId: dmThreadId,
        initiatorBotId: bot.id,
        nodes: [
          {
            id: "n_parallel_fail",
            type: "parallel",
            label: "必败并行",
            config: {
              branches: [
                { id: "bf1", label: "失败分支 A", instruction: "任务 A" },
                { id: "bf2", label: "失败分支 B", instruction: "任务 B" },
              ],
            },
          },
        ],
      },
      {
        threadId: dmThreadId,
        initiatorBotId: bot.id,
        dryRun: false,
        executeAgentNode: async () => {
          throw new Error("simulated worker failure");
        },
      },
    );

    expect(failedRes.ok).toBe(true);
    expect(failedRes.run?.status).toBe("failed");
    expect(failedRes.run?.outputs?.["__branchStatus:n_parallel_fail:bf1"]).toBe("failed");
    expect(failedRes.run?.outputs?.["__branchStatus:n_parallel_fail:bf2"]).toBe("failed");
  });
});
