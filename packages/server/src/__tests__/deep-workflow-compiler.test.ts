import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Bot, Message, ServerEvent } from "@3pace/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ThreePaceStore } from "../db.ts";
import { handleExtendedMutationRoute } from "../routes-ext.ts";
import {
  patchProposedWorkflow,
  proposeWorkflow,
  resolveWorkflowApprovalGate,
  startProposedWorkflow,
} from "../runtime/workflow-compiler.ts";

function makeTestBot(overrides: Partial<Bot> & { id: string; name: string; dmThreadId: string }): Bot {
  const now = Date.now();
  return {
    title: "Engineer",
    ownerId: "me",
    ownerName: "Operator",
    ownerDeviceName: "Workstation",
    engine: "claude",
    model: "claude-sonnet-4-6",
    effortLevel: "high",
    memoryGeneral: "",
    memoryOwnerPrivate: "",
    systemPrompt: "Test bot",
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

function seedRoomWithBots(store: ThreePaceStore): {
  leadBot: Bot;
  reviewerBot: Bot;
  specialistBot: Bot;
  dmThreadId: string;
  groupThreadId: string;
} {
  const now = Date.now();
  const leadBot = makeTestBot({
    id: "bot_lead_atlas",
    name: "Atlas",
    title: "Lead Architect",
    dmThreadId: "thr_dm_atlas",
    engine: "claude",
    model: "claude-sonnet-4-6",
    effortLevel: "high",
  });
  const reviewerBot = makeTestBot({
    id: "bot_reviewer_sentinel",
    name: "Sentinel",
    title: "Code Reviewer",
    dmThreadId: "thr_dm_sentinel",
    engine: "codex",
    model: "gpt-5.4",
    effortLevel: "xhigh",
  });
  const specialistBot = makeTestBot({
    id: "bot_spec_orbit",
    name: "Orbit",
    title: "Systems Engineer",
    dmThreadId: "thr_dm_orbit",
    engine: "gemini",
    model: "gemini-2.5-pro",
    effortLevel: "medium",
  });
  const groupThreadId = "thr_grp_deep_wf";

  store.mutate("seed_deep_wf", (draft) => {
    draft.me.name = "Operator";
    draft.me.assistantBotId = leadBot.id;
    draft.bots.push(leadBot, reviewerBot, specialistBot);
    draft.threads.push(
      {
        id: leadBot.dmThreadId,
        kind: "bot_dm",
        title: leadBot.name,
        targetId: leadBot.id,
        pinned: false,
        hidden: false,
        unreadCount: 0,
        lastMessageAt: now,
        lastMessagePreview: "",
      },
      {
        id: groupThreadId,
        kind: "group",
        title: "Core Architecture Room",
        targetId: "grp_deep_wf",
        pinned: false,
        hidden: false,
        unreadCount: 0,
        lastMessageAt: now,
        lastMessagePreview: "",
      },
    );
    draft.groups.push({
      id: "grp_deep_wf",
      name: "Core Architecture Room",
      threadId: groupThreadId,
      memberFriendIds: [],
      memberBotIds: [leadBot.id, reviewerBot.id, specialistBot.id],
      defaultResponder: { kind: "bot", botId: leadBot.id },
      discussionState: { enabled: true, style: "free" },
      createdAt: now,
      updatedAt: now,
    });
    draft.messagesByThread[leadBot.dmThreadId] = [];
    draft.messagesByThread[groupThreadId] = [];
  });

  return {
    leadBot,
    reviewerBot,
    specialistBot,
    dmThreadId: leadBot.dmThreadId,
    groupThreadId,
  };
}

function simpleMatchPath(pathname: string, pattern: string): Record<string, string> | null {
  const pathParts = pathname.split("/").filter(Boolean);
  const patParts = pattern.split("/").filter(Boolean);
  if (pathParts.length !== patParts.length) return null;
  const params: Record<string, string> = {};
  for (let i = 0; i < patParts.length; i += 1) {
    const pp = patParts[i]!;
    const vp = pathParts[i]!;
    if (pp.startsWith(":")) {
      params[pp.slice(1)] = decodeURIComponent(vp);
    } else if (pp !== vp) {
      return null;
    }
  }
  return params;
}

async function waitForCondition(predicate: () => boolean, timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, 15));
  }
  expect(predicate()).toBe(true);
}

describe("Deep WorkflowCompiler: HotBubble Attachment, Enriched Metadata & Approval Gate Lifecycle", () => {
  let tmpDir: string;
  let store: ThreePaceStore;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "3pace-deep-wf-compiler-"));
    store = new ThreePaceStore(tmpDir);
  });

  afterEach(() => {
    store.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("1. attaches proposeWorkflow onto a 3-minute-old streaming bot bubble with transient placeholder card without overwriting empty streaming text", () => {
    const { leadBot, reviewerBot, specialistBot, groupThreadId } = seedRoomWithBots(store);
    const now = Date.now();
    const streamingBubbleId = "msg_streaming_3min_old";
    const transientTaskLineId = "tl_transient_auto_solo";

    store.mutate("seed_3min_streaming_bubble", (draft) => {
      draft.taskLines.unshift({
        id: transientTaskLineId,
        threadId: groupThreadId,
        title: "Transient auto placeholder",
        status: "running",
        leadBotId: leadBot.id,
        steps: [
          {
            id: "st_auto_1",
            title: "Atlas · thinking",
            status: "running",
            assigneeName: leadBot.name,
          },
        ],
        subagents: [],
        liveTaskCard: {
          taskLineId: transientTaskLineId,
          mode: "solo",
          specEnabled: false,
          approvalRequired: false,
          phase: "running",
          leadBotId: leadBot.id,
          title: "Transient auto placeholder",
          startedAt: now - 180_000,
          updatedAt: now - 180_000,
          steps: [
            {
              id: "st_auto_1",
              title: "Atlas · thinking",
              status: "running",
            },
          ],
        },
        cardMessageId: streamingBubbleId,
        createdAt: now - 180_000,
        updatedAt: now - 180_000,
      });

      const streamingMsg: Message & { streaming?: boolean } = {
        id: streamingBubbleId,
        threadId: groupThreadId,
        role: "bot",
        senderBotId: leadBot.id,
        senderName: leadBot.name,
        kind: "text",
        text: "",
        streaming: true,
        liveTaskCard: structuredClone(draft.taskLines[0]!.liveTaskCard),
        createdAt: now - 180_000,
      };
      draft.messagesByThread[groupThreadId]!.push(streamingMsg);
    });

    const getSnapshotSpy = vi.spyOn(store, "getSnapshot");
    const getSnapshotRoSpy = vi.spyOn(store, "getSnapshotReadOnly");

    const proposed = proposeWorkflow(store, {
      threadId: groupThreadId,
      botId: leadBot.id,
      spec: {
        mode: "multi_bot",
        title: "重构工作流状态机",
        summary: "拆分为编译器深化与接口级验收两步",
        verifyMode: "independent",
        verifyBotName: "Sentinel",
        verifyModel: "gpt-5.4",
        maxRetries: 2,
        approvalRequired: true,
        approvalPrompt: "交付前请确认接口契约与测试结果",
        steps: [
          {
            id: "step_arch",
            title: "深化编译器模块",
            description: "补齐 assignee、reviewGate 与 approvalGate",
            instruction: "在 workflow-compiler.ts 中收敛热气泡生命周期",
            targetBotId: leadBot.id,
          },
          {
            id: "step_impl",
            title: "补充接口级回归单测",
            instruction: "覆盖流式气泡挂载与返工闭环",
            targetBotName: "Orbit",
            effort: "max",
          },
        ],
      },
    });

    expect(proposed.ok).toBe(true);
    expect(getSnapshotSpy).not.toHaveBeenCalled();
    expect(getSnapshotRoSpy).toHaveBeenCalled();

    // Must attach onto the exact 3-minute-old streaming bubble without prepending fallback text
    expect(proposed.cardMessageId).toBe(streamingBubbleId);
    const snap = store.getSnapshotReadOnly();
    const threadMsgs = snap.messagesByThread[groupThreadId] ?? [];
    expect(threadMsgs).toHaveLength(1);
    expect(threadMsgs[0]?.id).toBe(streamingBubbleId);
    expect(threadMsgs[0]?.text).toBe("");

    // Transient auto-created taskLine must be cleaned up
    expect(snap.taskLines.some((t) => t.id === transientTaskLineId)).toBe(false);
    expect(snap.taskLines.some((t) => t.id === proposed.taskLineId)).toBe(true);

    // Enriched card metadata assertions
    const card = threadMsgs[0]?.liveTaskCard;
    expect(card?.phase).toBe("proposed");
    expect(card?.scopeSummary).toBe("派给 2 位成员");
    expect(card?.approvalRequired).toBe(true);
    expect(card?.reviewGate).toEqual({
      mode: "independent",
      reviewerBotId: reviewerBot.id,
      reviewerName: "Sentinel",
      reviewerModel: "gpt-5.4",
      maxRetries: 2,
      retryCount: 0,
      status: "pending",
      summary: null,
    });
    expect(card?.approvalGate).toEqual({
      required: true,
      label: "交付前请确认接口契约与测试结果",
      approverUserId: null,
      status: "pending",
      decidedAt: null,
      feedback: null,
    });
    expect(card?.steps).toHaveLength(2);
    expect(card?.steps?.[0]).toMatchObject({
      id: "step_arch",
      title: "深化编译器模块",
      description: "补齐 assignee、reviewGate 与 approvalGate",
      assigneeKind: "bot",
      assigneeBotId: leadBot.id,
      assigneeName: "Atlas",
      model: "claude-sonnet-4-6",
      effort: "high",
      status: "pending",
    });
    expect(card?.steps?.[1]).toMatchObject({
      id: "step_impl",
      title: "补充接口级回归单测",
      description: "覆盖流式气泡挂载与返工闭环",
      assigneeKind: "bot",
      assigneeBotId: specialistBot.id,
      assigneeName: "Orbit",
      model: "gemini-2.5-pro",
      effort: "max",
      status: "pending",
    });
  });

  it("2. normalizes solo bot vs parallel temp_worker assignees, approval_gate nodes, and auto-derived scopeSummary", () => {
    const { leadBot, dmThreadId } = seedRoomWithBots(store);

    const soloRes = proposeWorkflow(store, {
      threadId: dmThreadId,
      botId: leadBot.id,
      spec: {
        mode: "solo",
        title: "单路修复",
        verifyMode: "self",
        steps: [{ title: "修复状态同步", instruction: "统一单气泡更新" }],
      },
    });
    expect(soloRes.ok).toBe(true);
    expect(soloRes.liveTaskCard?.scopeSummary).toBe("单人推进");
    expect(soloRes.liveTaskCard?.steps?.[0]).toMatchObject({
      assigneeKind: "bot",
      assigneeBotId: leadBot.id,
      assigneeName: "Atlas",
    });
    expect(soloRes.liveTaskCard?.reviewGate).toMatchObject({
      mode: "self",
      reviewerBotId: leadBot.id,
      reviewerName: "Atlas",
      status: "pending",
    });
    expect(soloRes.liveTaskCard?.approvalGate).toBeNull();

    const parallelRes = proposeWorkflow(store, {
      threadId: dmThreadId,
      botId: leadBot.id,
      spec: {
        mode: "parallel",
        title: "双路并行改造",
        steps: [
          { title: "实现运行时契约", instruction: "编写后端逻辑" },
          { title: "补齐回归测试", instruction: "编写接口单测" },
          { title: "上线前人工拍板", instruction: "确认变更范围", nodeKind: "approval_gate" },
        ],
      },
    });
    expect(parallelRes.ok).toBe(true);
    expect(parallelRes.liveTaskCard?.scopeSummary).toBe("2 路并行");
    expect(parallelRes.liveTaskCard?.steps?.[0]).toMatchObject({
      assigneeKind: "temp_worker",
      assigneeBotId: null,
      assigneeName: "临时工 #1",
    });
    expect(parallelRes.liveTaskCard?.steps?.[1]).toMatchObject({
      assigneeKind: "temp_worker",
      assigneeBotId: null,
      assigneeName: "临时工 #2",
    });
    expect(parallelRes.liveTaskCard?.steps?.[2]).toMatchObject({
      assigneeKind: "human",
    });
    expect(parallelRes.liveTaskCard?.approvalGate).toMatchObject({
      required: true,
      label: "交付前需你审批确认",
      status: "pending",
    });

    // Patching preserves and recomputes gates/metadata cleanly
    const patched = patchProposedWorkflow(store, parallelRes.taskLineId!, {
      approvalPrompt: "合并前请人工复核",
    });
    expect(patched.ok).toBe(true);
    expect(patched.liveTaskCard?.approvalGate?.label).toBe("合并前请人工复核");
    expect(patched.liveTaskCard?.scopeSummary).toBe("2 路并行");
  });

  it("3. evolves exact taskLineId and HotBubble in-place across proposed -> running -> awaiting_approval -> rework (running) -> awaiting_approval -> approve (completed)", async () => {
    const { leadBot, reviewerBot, dmThreadId } = seedRoomWithBots(store);
    const now = Date.now();
    const hotBubbleId = "msg_hot_bubble_lifecycle";

    store.mutate("seed_hot_bubble_prose", (draft) => {
      const bubble: Message & { streaming?: boolean } = {
        id: hotBubbleId,
        threadId: dmThreadId,
        role: "bot",
        senderBotId: leadBot.id,
        senderName: leadBot.name,
        kind: "text",
        text: "",
        streaming: true,
        createdAt: now - 200_000,
      };
      draft.messagesByThread[dmThreadId]!.push(bubble);
    });

    const proposed = proposeWorkflow(store, {
      threadId: dmThreadId,
      botId: leadBot.id,
      spec: {
        mode: "solo",
        title: "端到端审批流演进",
        verifyMode: "independent",
        verifyBotName: reviewerBot.name,
        maxRetries: 3,
        approvalRequired: true,
        approvalPrompt: "验收通过后请拍板放行",
        steps: [
          {
            id: "st_exec_1",
            title: "核心逻辑改造",
            description: "完成无克隆读取与状态机收敛",
            instruction: "实现核心改动",
          },
          {
            id: "st_exec_2",
            title: "边界验证",
            description: "校验全部异常分支",
            instruction: "运行测试套件",
          },
        ],
      },
    });
    expect(proposed.ok).toBe(true);
    expect(proposed.cardMessageId).toBe(hotBubbleId);

    // Simulate the AI finishing streaming its natural-language explanation into the same HotBubble
    store.mutate("finish_hot_bubble_prose_stream", (draft) => {
      const m = draft.messagesByThread[dmThreadId]?.find((x) => x.id === hotBubbleId) as
        | (Message & { streaming?: boolean })
        | undefined;
      if (m) {
        m.text = "我已梳理好两步改造方案，确认后即可在原气泡直接启动。";
        m.streaming = false;
      }
    });

    const emittedEvents: ServerEvent[] = [];
    const unsubscribe = store.subscribe((ev) => {
      emittedEvents.push(ev);
    });

    try {
      // Transition proposed -> running in-place
      const started = startProposedWorkflow(store, proposed.taskLineId!, {
        triggerAsync: true,
        leadCustomRunner: async ({ onDelta }) => {
          onDelta("首轮执行与校验已完成，等待人工拍板。");
          return "首轮执行与校验已完成，等待人工拍板。";
        },
      });

      expect(started.ok).toBe(true);
      expect(started.taskLineId).toBe(proposed.taskLineId);
      expect(started.cardMessageId).toBe(hotBubbleId);
      expect(started.liveTaskCard?.phase).toBe("running");
      expect(started.liveTaskCard?.scopeSummary).toBe("单人推进");
      expect(started.liveTaskCard?.reviewGate?.reviewerBotId).toBe(reviewerBot.id);
      expect(started.liveTaskCard?.approvalGate?.required).toBe(true);
      expect(started.liveTaskCard?.steps?.[0]?.assigneeName).toBe("Atlas");
      expect(started.liveTaskCard?.steps?.[0]?.status).toBe("running");

      // Wait for execution to finish -> must pause at awaiting_approval (NOT completed!)
      await waitForCondition(() => {
        const tl = store
          .getSnapshotReadOnly()
          .taskLines.find((t) => t.id === proposed.taskLineId);
        return tl?.liveTaskCard?.phase === "awaiting_approval";
      });

      const snapAwaiting = store.getSnapshotReadOnly();
      const tlAwaiting = snapAwaiting.taskLines.find((t) => t.id === proposed.taskLineId)!;
      expect(tlAwaiting.status).toBe("waiting_user");
      expect(tlAwaiting.cardMessageId).toBe(hotBubbleId);
      expect(tlAwaiting.liveTaskCard?.phase).toBe("awaiting_approval");
      expect(tlAwaiting.liveTaskCard?.approvalGate?.status).toBe("waiting");
      expect(tlAwaiting.liveTaskCard?.reviewGate?.status).toBe("passed");

      const bubbleAwaiting = (snapAwaiting.messagesByThread[dmThreadId] ?? []).find(
        (m) => m.id === hotBubbleId,
      );
      expect(bubbleAwaiting?.text).toBe("我已梳理好两步改造方案，确认后即可在原气泡直接启动。");
      expect(bubbleAwaiting?.liveTaskCard?.phase).toBe("awaiting_approval");
      expect(
        (snapAwaiting.messagesByThread[dmThreadId] ?? []).filter(
          (m) => m.liveTaskCard?.taskLineId === proposed.taskLineId,
        ),
      ).toHaveLength(1);

      // Decision 1: "rework" -> immediately transitions awaiting_approval -> running in-place
      let reworkPromptReceived = "";
      const reworked = resolveWorkflowApprovalGate(store, proposed.taskLineId!, {
        decision: "rework",
        feedback: "请补充超时边界测试",
        actorUserId: "me",
        triggerAsync: true,
        leadCustomRunner: async ({ userPrompt, onDelta }) => {
          reworkPromptReceived = userPrompt;
          await new Promise((r) => setTimeout(r, 15));
          onDelta("已按返工意见补齐超时边界测试。");
          return "已按返工意见补齐超时边界测试。";
        },
      });

      expect(reworked.ok).toBe(true);
      expect(reworked.taskLineId).toBe(proposed.taskLineId);
      expect(reworked.cardMessageId).toBe(hotBubbleId);
      expect(reworked.liveTaskCard?.phase).toBe("running");
      expect(reworked.liveTaskCard?.approvalGate?.status).toBe("rework_requested");
      expect(reworked.liveTaskCard?.approvalGate?.feedback).toBe("请补充超时边界测试");
      expect(reworked.liveTaskCard?.reviewGate?.retryCount).toBe(1);
      expect(
        store.getSnapshotReadOnly().taskLines.find((t) => t.id === proposed.taskLineId)?.status,
      ).toBe("running");

      // Wait for rework turn to finish -> returns to awaiting_approval
      await waitForCondition(() => {
        const tl = store
          .getSnapshotReadOnly()
          .taskLines.find((t) => t.id === proposed.taskLineId);
        return tl?.liveTaskCard?.phase === "awaiting_approval";
      });
      expect(reworkPromptReceived).toContain("请补充超时边界测试");

      // Decision 2: "approve" -> transitions awaiting_approval -> completed in-place + emits SSE update
      const eventsBeforeApprove = emittedEvents.length;
      const approved = resolveWorkflowApprovalGate(store, proposed.taskLineId!, {
        decision: "approve",
        actorUserId: "me",
      });

      expect(approved.ok).toBe(true);
      expect(approved.cardMessageId).toBe(hotBubbleId);
      expect(approved.liveTaskCard?.phase).toBe("completed");
      expect(approved.liveTaskCard?.approvalGate?.status).toBe("approved");
      expect(typeof approved.liveTaskCard?.approvalGate?.decidedAt).toBe("number");
      expect(approved.liveTaskCard?.reviewGate?.status).toBe("passed");

      const snapDone = store.getSnapshotReadOnly();
      const tlDone = snapDone.taskLines.find((t) => t.id === proposed.taskLineId)!;
      expect(tlDone.status).toBe("done");
      expect(tlDone.liveTaskCard?.phase).toBe("completed");

      const bubbleDone = (snapDone.messagesByThread[dmThreadId] ?? []).find(
        (m) => m.id === hotBubbleId,
      );
      expect(bubbleDone?.liveTaskCard?.phase).toBe("completed");
      expect(bubbleDone?.liveTaskCard?.approvalGate?.status).toBe("approved");

      const approveMsgEvents = emittedEvents
        .slice(eventsBeforeApprove)
        .filter(
          (ev): ev is Extract<ServerEvent, { type: "message_created" }> =>
            ev.type === "message_created" && ev.message.id === hotBubbleId,
        );
      expect(approveMsgEvents.length).toBeGreaterThanOrEqual(1);
      expect(approveMsgEvents[approveMsgEvents.length - 1]?.message.liveTaskCard?.phase).toBe(
        "completed",
      );
    } finally {
      unsubscribe();
    }
  });

  it("4. keeps parallel workflow attached to single HotBubble without duplicate task_card and resolves via POST /api/workflows/:taskLineId/resolve-gate", async () => {
    const { leadBot, groupThreadId } = seedRoomWithBots(store);
    const now = Date.now();
    const hotBubbleId = "msg_parallel_hot_bubble";

    store.mutate("seed_parallel_hot_bubble", (draft) => {
      draft.messagesByThread[groupThreadId]!.push({
        id: hotBubbleId,
        threadId: groupThreadId,
        role: "bot",
        senderBotId: leadBot.id,
        senderName: leadBot.name,
        kind: "text",
        text: "我将启动两名临时执行代理并行推进，完成后交由你审批。",
        createdAt: now - 120_000,
      });
    });

    const proposed = proposeWorkflow(store, {
      threadId: groupThreadId,
      botId: leadBot.id,
      spec: {
        mode: "parallel",
        title: "并行模块验证",
        approvalRequired: true,
        steps: [
          { id: "p_step_1", title: "子任务 A", instruction: "处理模块 A" },
          { id: "p_step_2", title: "子任务 B", instruction: "处理模块 B" },
        ],
      },
    });
    expect(proposed.ok).toBe(true);
    expect(proposed.cardMessageId).toBe(hotBubbleId);

    const started = startProposedWorkflow(store, proposed.taskLineId!, {
      triggerAsync: true,
      customWorkerRunner: async ({ role }) => `Completed ${role}`,
    });
    expect(started.ok).toBe(true);
    expect(started.cardMessageId).toBe(hotBubbleId);
    expect(started.liveTaskCard?.scopeSummary).toBe("2 路并行");
    expect(started.liveTaskCard?.approvalGate?.required).toBe(true);

    // Must NOT spawn a duplicate kind:"task_card" message beside the HotBubble
    const midMsgs = store.getSnapshotReadOnly().messagesByThread[groupThreadId] ?? [];
    expect(midMsgs.filter((m) => m.liveTaskCard?.taskLineId === proposed.taskLineId)).toHaveLength(
      1,
    );
    expect(midMsgs[0]?.id).toBe(hotBubbleId);

    await waitForCondition(() => {
      const tl = store
        .getSnapshotReadOnly()
        .taskLines.find((t) => t.id === proposed.taskLineId);
      return tl?.liveTaskCard?.phase === "awaiting_approval";
    });

    const routeRes = await handleExtendedMutationRoute(
      store,
      undefined,
      "POST",
      `/api/workflows/${encodeURIComponent(proposed.taskLineId!)}/resolve-gate`,
      { decision: "approve", actorUserId: "me" },
      simpleMatchPath,
    );

    expect(routeRes.handled).toBe(true);
    expect(routeRes.status).toBe(200);

    const finalSnap = store.getSnapshotReadOnly();
    const finalTl = finalSnap.taskLines.find((t) => t.id === proposed.taskLineId)!;
    expect(finalTl.status).toBe("done");
    expect(finalTl.liveTaskCard?.phase).toBe("completed");
    expect(finalTl.liveTaskCard?.approvalGate?.status).toBe("approved");
    const finalMsgs = finalSnap.messagesByThread[groupThreadId] ?? [];
    expect(
      finalMsgs.filter((m) => m.liveTaskCard?.taskLineId === proposed.taskLineId),
    ).toHaveLength(1);
    expect(finalMsgs[0]?.id).toBe(hotBubbleId);
    expect(finalMsgs[0]?.liveTaskCard?.phase).toBe("completed");
  });
});
