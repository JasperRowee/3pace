import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Bot, Message } from "@3pace/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { postThreadMessage } from "../chat-engine.ts";
import { dispatchIncomingPeerMessageToLocalBots } from "../chat/p2p-bridge.ts";
import { ThreePaceStore } from "../db.ts";
import {
  MAX_WORKFLOW_REWORK_ROUNDS,
  createWorkflowNet,
  detectReviewRejection,
  startEphemeralWorkflowNetRun,
  startWorkflowNetRun,
  type WorkflowNetAgentExecContext,
} from "../runtime/workflow-net.ts";

function makeBot(id: string, name: string, overrides?: Partial<Bot>): Bot {
  const now = Date.now();
  return {
    id,
    name,
    title: `${name} Engineer`,
    ownerId: "me",
    ownerName: "Jasper",
    ownerDeviceName: "Mac",
    dmThreadId: `thr_dm_${id}`,
    engine: "claude",
    model: "claude-sonnet-4-6",
    memoryGeneral: "",
    memoryOwnerPrivate: "",
    systemPrompt: `Test bot ${name}`,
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
    ...overrides,
  };
}

function seedGroupWorkspace(store: ThreePaceStore, workspaceDir: string) {
  const now = Date.now();
  const botAlpha = makeBot("bot_w4_alpha", "Alpha");
  const botBeta = makeBot("bot_w4_beta", "Beta");
  const botGamma = makeBot("bot_w4_gamma", "Gamma");
  const projectId = "proj_w4_demo";
  const groupId = "grp_w4_dev";
  const threadId = "thr_grp_w4_dev";

  store.mutate("seed_w4", (snap) => {
    snap.bots.push(botAlpha, botBeta, botGamma);
    snap.projects.push({
      id: projectId,
      name: "W4 Demo Project",
      description: "Test project",
      sharedMarkdown: "",
      memberFriendIds: [],
      botIds: [botAlpha.id, botBeta.id, botGamma.id],
      memberBotIds: [botAlpha.id, botBeta.id, botGamma.id],
      contentPolicy: {
        allowMemberDocEdit: true,
        allowMemberSheetWrite: true,
        allowMemberMiniAppWrite: true,
        allowMemberExport: true,
        allowExternalShare: true,
      },
      createdAt: now,
      updatedAt: now,
    });
    snap.mountedFolders.push({
      id: "mf_w4_demo",
      name: "w4-repo",
      rootPath: workspaceDir,
      projectId,
      addedAt: now,
    });
    snap.groups.push({
      id: groupId,
      name: "W4 Dev Group",
      threadId,
      projectId,
      memberFriendIds: [],
      memberBotIds: [botAlpha.id, botBeta.id, botGamma.id],
      defaultResponder: { kind: "auto" },
      recipientRouting: "auto",
      createdAt: now,
      updatedAt: now,
    });
    snap.threads.push({
      id: threadId,
      kind: "group",
      title: "W4 Dev Group",
      targetId: groupId,
      projectId,
      pinned: false,
      hidden: false,
      unreadCount: 0,
      lastMessagePreview: "",
      lastMessageAt: now,
    });
    snap.messagesByThread[threadId] = [];
  });

  return { botAlpha, botBeta, botGamma, projectId, groupId, threadId };
}

describe("W4: Workflow workspace/prompt/writable mode, review-reject auto-rework, and group routing", () => {
  let tmpDir: string;
  let workspaceDir: string;
  let store: ThreePaceStore;
  let prevTestMode: string | undefined;

  beforeEach(() => {
    prevTestMode = process.env.THREE_PACE_TEST_MODE;
    process.env.THREE_PACE_TEST_MODE = "1";
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "3pace-w4-"));
    workspaceDir = path.join(tmpDir, "demo-project-repo");
    fs.mkdirSync(workspaceDir, { recursive: true });
    store = new ThreePaceStore(path.join(tmpDir, "data"));
  });

  afterEach(() => {
    if (prevTestMode === undefined) {
      delete process.env.THREE_PACE_TEST_MODE;
    } else {
      process.env.THREE_PACE_TEST_MODE = prevTestMode;
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("1. Injects project workspaceDir + original taskPrompt + upstream outputs and passes readOnly: false / permissionMode: 'general' for write nodes", async () => {
    const { threadId, projectId } = seedGroupWorkspace(store, workspaceDir);
    const originalTask = "修复订单结算接口的并发幂等性缺陷并补充单测";
    const captured: WorkflowNetAgentExecContext[] = [];

    const res = await startEphemeralWorkflowNetRun(
      store,
      {
        name: "实现 → 并行验证 → 终审",
        threadId,
        projectId,
        nodes: [
          {
            id: "n_impl",
            type: "agent",
            label: "实现修复",
            config: { instruction: "" }, // intentionally empty instruction to verify never empty prompt
          },
          {
            id: "n_parallel",
            type: "parallel",
            label: "并行落地与验证",
            config: {
              branches: [
                { id: "b_code", label: "服务端修复", instruction: "落地核心代码修复" },
                { id: "b_verify", label: "回归验证", instruction: "运行单测验证修复" },
              ],
            },
          },
          {
            id: "n_review",
            type: "agent",
            label: "终审验收",
            config: { access: "read", instruction: "审查变更并给出验收结论" },
          },
        ],
        edges: [
          { id: "e1", from: "n_impl", to: "n_parallel" },
          { id: "e2", from: "n_parallel", to: "n_review" },
        ],
      },
      {
        threadId,
        triggerInput: originalTask,
        dryRun: false,
        executeAgentNode: async (ctx) => {
          captured.push(ctx);
          if (ctx.node.id === "n_impl") {
            return { output: "IMPL_ARTIFACT_IDEMPOTENCY_KEY" };
          }
          if (ctx.node.id === "n_parallel") {
            return { output: `BRANCH_OK_${ctx.branch?.id}` };
          }
          return { output: "审核通过：零阻断，0 REJECT，未退回" };
        },
      },
    );

    expect(res.ok).toBe(true);
    expect(res.run?.status).toBe("completed");
    expect(captured.length).toBe(4); // n_impl + 2 parallel branches + n_review

    const implCtx = captured.find((c) => c.node.id === "n_impl")!;
    expect(implCtx.readOnly).toBe(false);
    expect(implCtx.access).toBe("write");
    expect(implCtx.permissionMode).toBe("general");
    expect(implCtx.workspaceDir).toBe(workspaceDir);
    expect(implCtx.prompt).toContain(workspaceDir);
    expect(implCtx.prompt).toContain(originalTask);
    expect(implCtx.prompt.trim().length).toBeGreaterThan(20);

    const parallelCtxs = captured.filter((c) => c.node.id === "n_parallel");
    expect(parallelCtxs.length).toBe(2);
    for (const pCtx of parallelCtxs) {
      expect(pCtx.readOnly).toBe(false);
      expect(pCtx.access).toBe("write");
      expect(pCtx.permissionMode).toBe("general");
      expect(pCtx.prompt).toContain(workspaceDir);
      expect(pCtx.prompt).toContain(originalTask);
      expect(pCtx.prompt).toContain("IMPL_ARTIFACT_IDEMPOTENCY_KEY");
    }

    const reviewCtx = captured.find((c) => c.node.id === "n_review")!;
    expect(reviewCtx.readOnly).toBe(true);
    expect(reviewCtx.access).toBe("read");
    expect(reviewCtx.prompt).toContain(workspaceDir);
    expect(reviewCtx.prompt).toContain(originalTask);
    expect(reviewCtx.prompt).toContain("BRANCH_OK_b_code");
  });

  it("2. detectReviewRejection detects rejection verdicts and avoids false positives on negative-guard phrases", () => {
    const positiveCases = [
      "终审退回：缺少边界空值检查",
      "审核退回 - 测试覆盖率不足",
      "审阅退回，请补充鉴权校验",
      "VERDICT: REJECT (race condition in handler)",
      "STOP_UNRESOLVED: integration suite failing",
      "BLOCKED: database migration missing rollback",
      "结论：不通过，存在回归风险",
      "代码质量未达标，需要返工",
      "本次交付未通过验收",
      "单测通过，0 REJECT，但终审退回：缺少权限校验",
    ];
    for (const sample of positiveCases) {
      const res = detectReviewRejection(sample);
      expect(res.rejected, `expected rejection for: ${sample}`).toBe(true);
      expect(res.reason.length).toBeGreaterThan(0);
    }

    const negativeCases = [
      "审核通过：零阻断，0 REJECT，未退回，无阻断项",
      "全部用例通过，0 BLOCKED，无需返工，可以合入",
      "Review LGTM: non-blocking nit only, no reject",
      "验收通过，不需要返工，非不通过",
      "All checks green. Zero rejected items, zero blockers.",
      "",
    ];
    for (const sample of negativeCases) {
      const res = detectReviewRejection(sample);
      expect(res.rejected, `expected pass (no false positive) for: ${sample}`).toBe(false);
      expect(res.reason).toBe("");
    }
  });

  it("3a. Review rejection triggers automatic rework loop and passes on round 2", async () => {
    const { threadId, projectId } = seedGroupWorkspace(store, workspaceDir);
    const created = createWorkflowNet(store, {
      name: "自动返工闭环测试",
      threadId,
      projectId,
      nodes: [
        { id: "n_trigger", type: "trigger", label: "手动启动", x: 60, y: 140, config: { triggerKind: "manual" } },
        {
          id: "n_impl",
          type: "agent",
          label: "实现修复",
          x: 300,
          y: 140,
          config: { access: "write", instruction: "完成功能实现与单测" },
        },
        {
          id: "n_review",
          type: "agent",
          label: "终审验收",
          x: 540,
          y: 140,
          config: { access: "read", instruction: "严格审阅实现代码" },
        },
      ],
      edges: [
        { id: "e1", from: "n_trigger", to: "n_impl" },
        { id: "e2", from: "n_impl", to: "n_review" },
      ],
    });
    expect(created.ok).toBe(true);

    let implCalls = 0;
    let reviewCalls = 0;
    const implPrompts: string[] = [];

    const runRes = await startWorkflowNetRun(store, created.net!.id, {
      threadId,
      triggerInput: "实现用户导出接口",
      dryRun: false,
      executeAgentNode: async (ctx) => {
        if (ctx.node.id === "n_impl") {
          implCalls += 1;
          implPrompts.push(ctx.prompt);
          return { output: `实现版本 v${implCalls}` };
        }
        reviewCalls += 1;
        if (reviewCalls === 1) {
          return { output: "终审退回：缺少 CSV 注入转义与空列表边界测试" };
        }
        return { output: "审核通过：零阻断，0 REJECT，未退回" };
      },
    });

    expect(runRes.ok).toBe(true);
    expect(runRes.run?.status).toBe("completed");
    expect(implCalls).toBe(2);
    expect(reviewCalls).toBe(2);
    expect(implPrompts[1]).toContain("缺少 CSV 注入转义与空列表边界测试");
    expect(runRes.run?.outputs?.["__completion_summary"]).toContain("已全部完成");
  });

  it("3b. Still rejected after MAX_WORKFLOW_REWORK_ROUNDS marks run failed with 未通过验收 (never 已全部完成)", async () => {
    const { threadId, projectId } = seedGroupWorkspace(store, workspaceDir);
    const created = createWorkflowNet(store, {
      name: "持续退回验收测试",
      threadId,
      projectId,
      nodes: [
        { id: "n_trigger", type: "trigger", label: "手动启动", x: 60, y: 140, config: { triggerKind: "manual" } },
        {
          id: "n_impl",
          type: "agent",
          label: "编码实现",
          x: 300,
          y: 140,
          config: { access: "write", instruction: "编写修复补丁" },
        },
        {
          id: "n_review",
          type: "agent",
          label: "终审验收",
          x: 540,
          y: 140,
          config: { access: "read", instruction: "终审验收代码" },
        },
      ],
      edges: [
        { id: "e1", from: "n_trigger", to: "n_impl" },
        { id: "e2", from: "n_impl", to: "n_review" },
      ],
    });
    expect(created.ok).toBe(true);

    let implCalls = 0;
    let reviewCalls = 0;
    const runRes = await startWorkflowNetRun(store, created.net!.id, {
      threadId,
      triggerInput: "修复支付回调签名校验",
      dryRun: false,
      executeAgentNode: async (ctx) => {
        if (ctx.node.id === "n_impl") {
          implCalls += 1;
          return { output: `修复尝试 #${implCalls}` };
        }
        reviewCalls += 1;
        return { output: `终审退回（第 ${reviewCalls} 次）：签名校验仍可被绕过` };
      },
    });

    expect(runRes.ok).toBe(true);
    expect(implCalls).toBe(MAX_WORKFLOW_REWORK_ROUNDS + 1);
    expect(reviewCalls).toBe(MAX_WORKFLOW_REWORK_ROUNDS + 1);
    expect(runRes.run?.status).toBe("failed");

    const summary = runRes.run?.outputs?.["__completion_summary"] ?? "";
    expect(summary).toContain("### 工作流「持续退回验收测试」未通过验收（已退回）");
    expect(summary).not.toContain("已全部完成");

    const snap = store.getSnapshot();
    const threadMsgs = snap.messagesByThread[threadId] ?? [];
    const cardOrSummaryMsg = threadMsgs.find((m) => m.text.includes("未通过验收（已退回）"));
    expect(cardOrSummaryMsg).toBeDefined();
    expect(cardOrSummaryMsg?.text).not.toContain("已全部完成");
  });

  it("4a. Local unmentioned group message dispatches to strictly 1 lead bot (even in parallel discussion mode), while explicit @Bot1 @Bot2 dispatches both", () => {
    const { threadId, botAlpha, botBeta } = seedGroupWorkspace(store, workspaceDir);

    // Unmentioned message in parallel discussion mode: MUST dispatch to strictly 1 lead bot
    const unmentionedRes = postThreadMessage(store, threadId, {
      text: "大家怎么看这个缓存失效策略？",
      discussion: { enabled: true, style: "parallel" },
    });
    expect(unmentionedRes.ok).toBe(true);
    expect(unmentionedRes.botMessages.length).toBe(1);

    // Explicit multi-bot @mention: MUST dispatch to both explicitly mentioned bots
    const multiMentionRes = postThreadMessage(store, threadId, {
      text: `@${botAlpha.name} @${botBeta.name} 请分别给出评审意见`,
    });
    expect(multiMentionRes.ok).toBe(true);
    expect(multiMentionRes.botMessages.length).toBe(2);
    const repliedIds = multiMentionRes.botMessages.map((m) => m.senderBotId);
    expect(repliedIds).toContain(botAlpha.id);
    expect(repliedIds).toContain(botBeta.id);
  });

  it("4b. P2P incoming group message without explicit @ dispatches to at most 1 local bot, while explicit @Bot1 @Bot2 dispatches both", () => {
    const { threadId, groupId, botAlpha, botBeta } = seedGroupWorkspace(store, workspaceDir);

    // Add a remote friend to the group and an existing bot message to test replyToId
    const existingAlphaMsg: Message = {
      id: "msg_alpha_prev",
      threadId,
      role: "bot",
      senderBotId: botAlpha.id,
      senderName: botAlpha.name,
      kind: "text",
      text: "这是 Alpha 的回复",
      createdAt: Date.now() - 1000,
    };
    store.mutate("add_friend_and_prev_msg", (snap) => {
      const grp = snap.groups.find((g) => g.id === groupId)!;
      grp.memberFriendIds.push("friend_remote_1");
      snap.friends.push({
        id: "friend_remote_1",
        name: "Alice",
        irohNodeId: "node_alice_w4",
        status: "online",
        dmThreadId: "thr_dm_friend_remote_1",
        addedAt: Date.now(),
      });
      (snap.messagesByThread[threadId] ??= []).push(existingAlphaMsg);
    });

    // Unmentioned P2P group message (no @, no replyToId): 0 bots (<= 1)
    const unmentionedP2p = dispatchIncomingPeerMessageToLocalBots(store, threadId, {
      id: "msg_peer_unmentioned",
      threadId,
      role: "user",
      senderFriendId: "friend_remote_1",
      senderName: "Alice",
      isRemoteFriend: true,
      kind: "text",
      text: "午饭吃什么？",
      createdAt: Date.now(),
    });
    expect(unmentionedP2p.dispatchedBotIds.length).toBeLessThanOrEqual(1);
    expect(unmentionedP2p.dispatchedBotIds.length).toBe(0);

    // Unmentioned P2P reply to Alpha's message: strictly 1 bot (Alpha)
    const replyP2p = dispatchIncomingPeerMessageToLocalBots(store, threadId, {
      id: "msg_peer_reply",
      threadId,
      role: "user",
      senderFriendId: "friend_remote_1",
      senderName: "Alice",
      isRemoteFriend: true,
      kind: "text",
      text: "能再展开讲讲吗？",
      replyToId: existingAlphaMsg.id,
      createdAt: Date.now(),
    });
    expect(replyP2p.dispatchedBotIds).toEqual([botAlpha.id]);

    // Explicit @Alpha @Beta P2P message: dispatches both local bots
    const multiMentionP2p = dispatchIncomingPeerMessageToLocalBots(store, threadId, {
      id: "msg_peer_multi",
      threadId,
      role: "user",
      senderFriendId: "friend_remote_1",
      senderName: "Alice",
      isRemoteFriend: true,
      kind: "text",
      text: `@${botAlpha.name} @${botBeta.name} 请同步核查接口文档`,
      createdAt: Date.now(),
    });
    expect(multiMentionP2p.dispatchedBotIds).toEqual([botAlpha.id, botBeta.id]);
  });
});
