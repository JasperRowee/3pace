import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Bot, BotTurnPhase, DocItem, Friend, Group, Message, Project } from "@3pace/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildSplitPromptContext, classifyToolTurnPhase } from "../ai/runner.ts";
import { ThreePaceStore } from "../db.ts";
import { P2pSyncCoordinator } from "../p2p/sync.ts";
import {
  listWorkflowNets,
  resolveWorkflowNetGate,
  startWorkflowNetRun,
  type WorkflowNetAgentExecutor,
} from "../runtime/workflow-net.ts";

describe("v0.4.3 P2P envelope bloat fix, 8-state bot status, shared specs & workflow completion summary", () => {
  let tmpDir: string;
  let store: ThreePaceStore;
  let sync: P2pSyncCoordinator;

  const peerNodeId = "iroh://peer-teammate-0001";
  const groupId = "grp_v043_team";
  const threadId = "thr_v043_team";
  const projectId = "proj_v043_shared";
  const remoteBotId = "bot_remote_taffy";

  beforeEach(() => {
    process.env.THREE_PACE_TEST_MODE = "1";
    process.env.THREE_PACE_DEMO_SEED = "0";
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "3pace-v043-p2p-status-"));
    store = new ThreePaceStore(tmpDir);
    sync = new P2pSyncCoordinator(store);

    const now = Date.now();
    store.mutate("seed_v043_fixture", (snap) => {
      snap.me.irohNodeId = "iroh://local-me-0000";

      const friend: Friend = {
        id: "fr_teammate_1",
        name: "Teammate",
        irohNodeId: peerNodeId,
        status: "online",
        note: "",
        dmThreadId: "thr_dm_teammate",
        addedAt: now,
      };
      snap.friends.push(friend);

      const remoteBot: Bot = {
        id: remoteBotId,
        name: "Taffy",
        title: "Remote Design & Code Bot",
        ownerId: friend.id,
        ownerName: friend.name,
        ownerDeviceName: "Teammate Mac",
        ownerNodeId: peerNodeId,
        isRemoteFriendBot: true,
        engine: "claude",
        model: "claude-sonnet-4-6",
        memoryGeneral: "",
        memoryOwnerPrivate: "",
        systemPrompt: "You are Taffy.",
        callPolicy: {
          allowedCallers: [snap.me.id, friend.id],
          allowChatAndRead: true,
          allowDocAndSheetWrite: true,
          allowShellExecution: true,
          allowMiniAppWrite: true,
          allowBrowserControl: false,
          exposeOwnerPrivateMemoryInGroups: false,
        },
        skillIds: [],
        busy: false,
        turnPhase: "idle",
        currentActivity: null,
        dmThreadId: "thr_dm_remote_taffy",
        createdAt: now,
      };
      snap.bots.push(remoteBot);

      const project: Project = {
        id: projectId,
        name: "3pace Team Project",
        description: "Shared workspace",
        sharedMarkdown: "",
        normDocs: [],
        botIds: [snap.bots[0]!.id, remoteBotId],
        memberBotIds: [snap.bots[0]!.id, remoteBotId],
        memberFriendIds: [friend.id],
        contentPolicy: {
          allowMemberDocEdit: true,
          allowMemberSheetWrite: true,
          allowMemberMiniAppWrite: true,
          allowMemberExport: true,
          allowExternalShare: false,
        },
        createdAt: now,
        updatedAt: now,
      };
      snap.projects.push(project);

      const group: Group = {
        id: groupId,
        name: "Design & Eng Team",
        projectId,
        threadId,
        memberBotIds: [snap.bots[0]!.id, remoteBotId],
        memberFriendIds: [friend.id],
        defaultResponder: { kind: "auto" },
        createdAt: now,
      };
      snap.groups.push(group);

      snap.threads.push({
        id: threadId,
        kind: "group",
        targetId: groupId,
        title: group.name,
        projectId,
        unreadCount: 0,
        pinned: false,
        hidden: false,
        lastMessagePreview: "",
        lastMessageAt: now,
      });
      snap.messagesByThread[threadId] = [];
    });
  });

  afterEach(() => {
    sync.stopBackgroundPullSync();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("1. buildOutboundMessageForP2p skips inlining >16 KB attachments while keeping tiny <=16 KB fixtures", () => {
    const bigFile = path.join(tmpDir, "screenshot-476kb.png");
    const smallFile = path.join(tmpDir, "tiny-icon.png");
    fs.writeFileSync(bigFile, Buffer.alloc(360 * 1024, 0xab));
    fs.writeFileSync(smallFile, Buffer.alloc(2 * 1024, 0xcd));

    const msg: Message = {
      id: "msg_att_test",
      threadId,
      role: "user",
      kind: "text",
      senderName: "Me",
      text: "Check these screenshots",
      attachments: [
        {
          id: "att_big",
          name: "screenshot-476kb.png",
          mimeType: "image/png",
          sizeBytes: 360 * 1024,
          kind: "image",
          url: "/api/attachments/att_big/screenshot-476kb.png",
          localPath: bigFile,
        },
        {
          id: "att_small",
          name: "tiny-icon.png",
          mimeType: "image/png",
          sizeBytes: 2 * 1024,
          kind: "image",
          url: "/api/attachments/att_small/tiny-icon.png",
          localPath: smallFile,
        },
      ],
      createdAt: Date.now(),
    };

    const outbound = sync.buildOutboundMessageForP2p(msg);
    const outAtts = outbound.attachments as Array<{
      id: string;
      localPath?: string;
      inlineDataUrl?: string;
    }>;

    const bigOut = outAtts.find((a) => a.id === "att_big")!;
    const smallOut = outAtts.find((a) => a.id === "att_small")!;

    expect(bigOut.localPath).toBeUndefined();
    expect(bigOut.inlineDataUrl).toBeUndefined();

    expect(smallOut.localPath).toBeUndefined();
    expect(typeof smallOut.inlineDataUrl).toBe("string");
    expect(smallOut.inlineDataUrl).toMatch(/^data:image\/png;base64,/);

    // Total serialized outbound message stays small (nowhere near 476 KB)
    expect(JSON.stringify(outbound).length).toBeLessThan(8 * 1024);
  });

  it("2. handleIncomingBotTurnStatus updates remote Bot's 8-state turnPhase and upserts streaming partialText", () => {
    // Also verify tool -> phase classification
    expect(classifyToolTurnPhase("read_file", "src/index.ts").turnPhase).toBe("reading");
    expect(classifyToolTurnPhase("edit_file", "src/index.ts").turnPhase).toBe("operating");
    expect(classifyToolTurnPhase("run_command", "pnpm test -- vitest").turnPhase).toBe("testing");
    expect(classifyToolTurnPhase("run_command", "mkdir -p dist").turnPhase).toBe("operating");
    expect(classifyToolTurnPhase("invoke_subagent", "delegate").turnPhase).toBe("delegating");

    const phases: Array<{ phase: BotTurnPhase; activity: string; busy: boolean }> = [
      { phase: "accepted", activity: "已接单", busy: true },
      { phase: "reading", activity: "正在查资料 / 读代码", busy: true },
      { phase: "editing", activity: "正在动手中", busy: true },
      { phase: "testing", activity: "正在测试验证", busy: true },
      { phase: "delegating", activity: "派单协作中", busy: true },
      { phase: "waiting_approval", activity: "等你拍板", busy: false },
    ];

    for (const step of phases) {
      const res = sync.handleIncomingBotTurnStatus({
        fromNodeId: peerNodeId,
        threadId,
        groupId,
        botId: "bot_origin_taffy",
        botName: "Taffy",
        turnPhase: step.phase,
        currentActivity: step.activity,
        busy: step.busy,
        at: Date.now(),
      });
      expect(res.ok).toBe(true);
      const bot = store.getSnapshot().bots.find((b) => b.id === remoteBotId)!;
      expect(bot.turnPhase).toBe(step.phase);
      expect(bot.currentActivity).toBe(step.activity);
      expect(bot.busy).toBe(step.busy);
    }

    // Stream partialText chunks and verify message upsert
    const streamMsgId = "msg_remote_stream_1";
    const chunk1 = sync.handleIncomingBotTurnStatus({
      fromNodeId: peerNodeId,
      threadId,
      groupId,
      botId: "bot_origin_taffy",
      botName: "Taffy",
      turnPhase: "thinking",
      currentActivity: "思考中",
      busy: true,
      messageId: streamMsgId,
      partialText: "正在分析架构...",
      at: Date.now(),
    });
    expect(chunk1.ok).toBe(true);
    expect(chunk1.upsertedMessageId).toBe(streamMsgId);

    const chunk2 = sync.handleIncomingBotTurnStatus({
      fromNodeId: peerNodeId,
      threadId,
      groupId,
      botId: "bot_origin_taffy",
      botName: "Taffy",
      turnPhase: "thinking",
      currentActivity: "思考中",
      busy: true,
      messageId: streamMsgId,
      partialText: "正在分析架构...已完成初步方案！",
      at: Date.now(),
    });
    expect(chunk2.ok).toBe(true);

    const msgs = store.getSnapshot().messagesByThread[threadId] ?? [];
    const matchedMsgs = msgs.filter((m) => m.id === streamMsgId);
    expect(matchedMsgs).toHaveLength(1);
    expect(matchedMsgs[0]!.text).toBe("正在分析架构...已完成初步方案！");
    expect(matchedMsgs[0]!.isRemoteFriend).toBe(false);

    // Transition back to idle
    const idleRes = sync.handleIncomingBotTurnStatus({
      fromNodeId: peerNodeId,
      threadId,
      groupId,
      botId: "bot_origin_taffy",
      botName: "Taffy",
      turnPhase: "idle",
      currentActivity: null,
      busy: false,
      at: Date.now(),
    });
    expect(idleRes.ok).toBe(true);
    const botAfter = store.getSnapshot().bots.find((b) => b.id === remoteBotId)!;
    expect(botAfter.turnPhase).toBe("idle");
    expect(botAfter.busy).toBe(false);
    expect(botAfter.currentActivity).toBeNull();
  });

  it("3. buildSplitPromptContext auto-injects synced project design spec docs for all Bots in the group", () => {
    const now = Date.now();
    store.mutate("add_shared_spec_docs", (snap) => {
      const designDoc: DocItem = {
        id: "doc_design_spec_1",
        title: "DESIGN.md — 团队设计规范",
        kind: "doc",
        ownerId: snap.me.id,
        ownerName: snap.me.name,
        projectId,
        groupId,
        visibility: "shared",
        grants: [],
        content: "1. 主色采用 #3B82F6；2. 所有按钮圆角 8px；3. 禁止内联大图片到 P2P 信封。",
        createdBy: "person",
        createdAt: now,
        updatedAt: now,
      };
      const unrelatedDoc: DocItem = {
        id: "doc_random_notes",
        title: "午餐菜单",
        kind: "doc",
        ownerId: snap.me.id,
        ownerName: snap.me.name,
        projectId,
        visibility: "shared",
        grants: [],
        content: "今天吃拉面",
        createdBy: "person",
        createdAt: now,
        updatedAt: now,
      };
      snap.docs.push(designDoc, unrelatedDoc);
    });

    const snap = store.getSnapshot();
    const localBot = snap.bots[0]!;
    const remoteBot = snap.bots.find((b) => b.id === remoteBotId)!;

    for (const bot of [localBot, remoteBot]) {
      const ctx = buildSplitPromptContext(snap, threadId, bot, true, null, store);
      expect(ctx.systemPrompt).toContain("[Project Shared Specs & Team Memory]");
      expect(ctx.systemPrompt).toContain("DESIGN.md — 团队设计规范");
      expect(ctx.systemPrompt).toContain("主色采用 #3B82F6");
      expect(ctx.systemPrompt).not.toContain("今天吃拉面");
      expect(ctx.systemPrompt).toContain("doc_create");
      expect(ctx.systemPrompt).toContain("列为设计规范");
    }
  });

  it("4. Workflow net completion posts a visible summary message after final gate approval & keeps clean 8 built-in presets", async () => {
    const presets = listWorkflowNets(store);
    expect(presets.filter((n) => n.builtIn)).toHaveLength(8);
    expect(presets.find((n) => n.id === "tpl_blind_2way_design_direct")).toBeUndefined();
    // v0.5.0 curated blind preset: blind dispatch → human pick gate → direct execute
    const blindPreset = presets.find((n) => n.id === "tpl_blind_design_direct");
    expect(blindPreset).toBeDefined();
    const dispatchNode = blindPreset!.nodes.find((n) => n.config.blockKind === "dispatch");
    const executeNode = blindPreset!.nodes.find((n) => n.config.blockKind === "execute");
    expect(dispatchNode?.config.dispatchCategory).toBe("blind");
    expect(executeNode?.config.executeMode).toBe("direct");

    // Run tpl_design_approve_parallel_tdd_review (pauses at approval gate n_gate after design)
    const executeAgentNode: WorkflowNetAgentExecutor = async (ctx) => ({
      output: `真实执行结果(${ctx.node.label})`,
      botName: "LocalBot",
    });
    const startRes = await startWorkflowNetRun(store, "tpl_design_approve_parallel_tdd_review", {
      threadId,
      triggerInput: "实现 v0.4.3 状态同步",
      dryRun: false,
      executeAgentNode,
    });
    expect(startRes.ok).toBe(true);
    expect(startRes.run?.status).toBe("waiting_gate");

    const beforeMsgsCount = (store.getSnapshot().messagesByThread[threadId] ?? []).length;

    // Approve the gate -> downstream TDD + review run, transitions to completed & posts summary
    const approveRes = await resolveWorkflowNetGate(store, startRes.run!.id, {
      decision: "approve",
      comment: "通过上线",
      dryRun: false,
      executeAgentNode,
    });
    expect(approveRes.ok).toBe(true);
    expect(approveRes.run?.status).toBe("completed");

    // Unified Hot Bubble invariant (AGENTS.md §2): the completion summary is folded into the existing
    // msg_wfcard_<runId> task card instead of posting a duplicate standalone 已全部完成 bubble.
    const afterMsgs = store.getSnapshot().messagesByThread[threadId] ?? [];
    expect(afterMsgs.length).toBe(beforeMsgsCount);
    expect(afterMsgs.filter((m) => m.kind === "text" && m.text.includes("已全部完成"))).toHaveLength(0);
    const summaryMsg = afterMsgs.find((m) => m.id === `msg_wfcard_${startRes.run!.id}`)!;
    expect(summaryMsg).toBeDefined();
    expect(summaryMsg.role).toBe("bot");
    expect(summaryMsg.liveTaskCard?.phase).toBe("completed");
    expect(summaryMsg.text).toContain("工作流「设计 → 审批 → 并行 TDD → 验收」已全部完成");
    expect(summaryMsg.text).toContain("方案设计");
    expect(summaryMsg.text).toContain("人工审批");
    expect(summaryMsg.text).toContain("多路并行全程 TDD");
    expect(summaryMsg.text).toContain("终审验收");
  });
});
