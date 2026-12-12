import { describe, expect, it } from "vitest";
import { BOT_TURN_PHASE_LABELS, type AppBootstrapSnapshot, type BotTurnPhase } from "@3pace/shared";
import { classifyToolTurnPhase } from "../ai/runner.ts";
import {
  deriveWorkflowMirrorTurnPhase,
  syncWorkflowBotTurnPhaseInDraft,
} from "../ai/workflow-mirror.ts";
import {
  deriveFrontDeskStatus,
  formatElapsedTimer,
  hasPendingInteractiveCard,
  hasRunningBackgroundTask,
  isFailedWorkflowStatus,
  isFrontDeskWorkflowHardTerminal,
  isHardTerminalWorkflowStatus,
  isRunningBackgroundWorkflowStatus,
  isTerminalWorkflowStatus,
  partitionUnifiedChainForFrontDesk,
  shouldShowFrontDeskHotBubble,
} from "../../../desktop/src/views/messages/frontDeskStatus.ts";

describe("Track 1A — Backend turnPhase classification (runner.ts)", () => {
  it("maps read / grep / ls and read-only shell commands to reading", () => {
    expect(classifyToolTurnPhase("read_file", "src/index.ts").turnPhase).toBe("reading");
    expect(classifyToolTurnPhase("grep", "foo").turnPhase).toBe("reading");
    expect(classifyToolTurnPhase("ls", "packages/").turnPhase).toBe("reading");
    expect(classifyToolTurnPhase("run_command", "git status").turnPhase).toBe("reading");
  });

  it("maps web search / mail_* / query tools to searching", () => {
    expect(classifyToolTurnPhase("web_search", "3pace release").turnPhase).toBe("searching");
    expect(classifyToolTurnPhase("search_web", "vitest docs").turnPhase).toBe("searching");
    expect(classifyToolTurnPhase("mail_search", "invoice").turnPhase).toBe("searching");
    expect(classifyToolTurnPhase("mail_list", "inbox").turnPhase).toBe("searching");
    expect(classifyToolTurnPhase("query_metrics", "latency").turnPhase).toBe("searching");
    expect(classifyToolTurnPhase("search_emails", "OTP").turnPhase).toBe("searching");
  });

  it("maps edit / shell / browser_action / os_control to operating", () => {
    expect(classifyToolTurnPhase("edit_file", "src/app.tsx").turnPhase).toBe("operating");
    expect(classifyToolTurnPhase("write_file", "README.md").turnPhase).toBe("operating");
    expect(classifyToolTurnPhase("run_command", "mkdir -p dist").turnPhase).toBe("operating");
    expect(classifyToolTurnPhase("browser_action", "click submit").turnPhase).toBe("operating");
    expect(classifyToolTurnPhase("os_control", "focus window").turnPhase).toBe("operating");
    expect(classifyToolTurnPhase("macos_ui_action", "click").turnPhase).toBe("operating");
  });

  it("maps test commands to testing", () => {
    expect(classifyToolTurnPhase("run_command", "pnpm --filter @3pace/server test vitest").turnPhase).toBe("testing");
  });

  it("maps dispatch / delegate tools to delegating", () => {
    expect(classifyToolTurnPhase("dispatch", "worker-1").turnPhase).toBe("delegating");
    expect(classifyToolTurnPhase("delegate", "reviewer").turnPhase).toBe("delegating");
    expect(classifyToolTurnPhase("dispatch_parallel_tasks", "2 workers").turnPhase).toBe("delegating");
    expect(classifyToolTurnPhase("invoke_subagent", "research").turnPhase).toBe("delegating");
  });

  it("falls back to thinking for unknown or empty tools", () => {
    expect(classifyToolTurnPhase("", "").turnPhase).toBe("thinking");
    expect(classifyToolTurnPhase("custom_unknown_tool", "something").turnPhase).toBe("thinking");
  });
});

describe("Track 1A — Workflow mirror turnPhase (workflow-mirror.ts)", () => {
  it("derives collaborating while agent or parallel nodes are running", () => {
    expect(
      deriveWorkflowMirrorTurnPhase({
        phase: "running",
        mode: "parallel",
        steps: [{ status: "running", nodeKind: "agent", title: "Implement UI" }],
      }),
    ).toBe("collaborating");

    expect(
      deriveWorkflowMirrorTurnPhase({
        phase: "running",
        nodeStates: {
          n1: { status: "running", kind: "parallel" },
        },
      }),
    ).toBe("collaborating");

    expect(
      deriveWorkflowMirrorTurnPhase(
        { phase: "running" },
        [{ status: "running", role: "Frontend Worker" }],
      ),
    ).toBe("collaborating");
  });

  it("derives reviewing while review or gate nodes are running", () => {
    expect(
      deriveWorkflowMirrorTurnPhase({
        phase: "running",
        reviewGate: { status: "running", mode: "auto" },
      }),
    ).toBe("reviewing");

    expect(
      deriveWorkflowMirrorTurnPhase({
        phase: "running",
        nodeStates: {
          n1: { status: "running", kind: "agent" },
          n2: { status: "running", kind: "gate" },
        },
      }),
    ).toBe("reviewing");

    expect(
      deriveWorkflowMirrorTurnPhase({
        phase: "running",
        steps: [{ status: "running", nodeKind: "review", title: "Final Review" }],
      }),
    ).toBe("reviewing");
  });

  it("returns null when no workflow nodes are running (preserving default thinking)", () => {
    expect(
      deriveWorkflowMirrorTurnPhase({
        phase: "completed",
        mode: "parallel",
        steps: [{ status: "done", nodeKind: "agent", title: "Done" }],
      }),
    ).toBeNull();
  });

  it("syncs busy bot turnPhase in draft without overriding waiting_approval", () => {
    const snap = {
      bots: [
        { id: "bot_1", busy: true, turnPhase: "thinking" as BotTurnPhase },
        { id: "bot_2", busy: true, turnPhase: "waiting_approval" as BotTurnPhase },
      ],
    } as unknown as AppBootstrapSnapshot;

    const p1 = syncWorkflowBotTurnPhaseInDraft(snap, "bot_1", {
      phase: "running",
      nodeStates: { n1: { status: "running", kind: "review" } },
    });
    expect(p1).toBe("reviewing");
    expect(snap.bots[0]!.turnPhase).toBe("reviewing");

    const p2 = syncWorkflowBotTurnPhaseInDraft(snap, "bot_2", {
      phase: "running",
      nodeStates: { n1: { status: "running", kind: "agent" } },
    });
    expect(p2).toBe("collaborating");
    expect(snap.bots[1]!.turnPhase).toBe("waiting_approval");
  });
});

describe("Track 1A — Front-desk status derivation (frontDeskStatus.ts)", () => {
  it("derives status label strictly from turnPhase + BOT_TURN_PHASE_LABELS", () => {
    const phases: BotTurnPhase[] = [
      "thinking",
      "reading",
      "searching",
      "operating",
      "delegating",
      "collaborating",
      "reviewing",
      "writing",
      "testing",
    ];
    for (const phase of phases) {
      const res = deriveFrontDeskStatus({ turnPhase: phase, busy: true }, { startedAt: 1000 });
      expect(res.phase).toBe(phase);
      expect(res.label).toBe(BOT_TURN_PHASE_LABELS[phase]);
      expect(res.startedAt).toBe(1000);
    }
  });

  it("never guesses status label from currentActivity text", () => {
    const botWithActivity = {
      turnPhase: "thinking" as BotTurnPhase,
      busy: true,
      currentActivity: "正在读取 /etc/hosts 并搜索网页",
    };
    const res = deriveFrontDeskStatus(botWithActivity, { createdAt: 2000 });
    expect(res.phase).toBe("thinking");
    expect(res.label).toBe("思考中");
    expect(res.startedAt).toBe(2000);
  });

  it("falls back to run.turnPhase or thinking when bot.turnPhase is idle or absent", () => {
    expect(deriveFrontDeskStatus({ turnPhase: "idle" }, { turnPhase: "writing", startedAt: 5000 })).toEqual({
      phase: "writing",
      label: "撰写回复中",
      startedAt: 5000,
    });
    expect(deriveFrontDeskStatus(null, null)).toEqual({
      phase: "thinking",
      label: "思考中",
      startedAt: null,
    });
  });

  it("formats elapsed timer cleanly with zero-padded seconds", () => {
    expect(formatElapsedTimer(1000, 5000)).toBe("04s");
    expect(formatElapsedTimer(1000, 1000)).toBe("00s");
    expect(formatElapsedTimer(1000, 66_000)).toBe("1m 05s");
    expect(formatElapsedTimer(1000, 3_721_000)).toBe("1h 02m");
    expect(formatElapsedTimer(null, 5000)).toBe("");
  });
});

describe("Track 1A — Failed workflow terminal state & unified chain partitioning (frontDeskStatus.ts)", () => {
  it("treats failed/error/cancelled/stopped/interrupted as strictly terminal BEFORE stale steps or streaming", () => {
    for (const terminalStatus of ["failed", "error", "cancelled", "stopped", "interrupted", "FAILED"]) {
      expect(isHardTerminalWorkflowStatus(terminalStatus)).toBe(true);
      expect(isTerminalWorkflowStatus(terminalStatus)).toBe(true);
      expect(
        shouldShowFrontDeskHotBubble({
          workflowStatus: terminalStatus,
          isStreaming: true,
          hasRunningTool: true,
          activeWorkflowStepCount: 3,
          hasActiveLoop: true,
        }),
      ).toBe(false);
    }

    expect(isFrontDeskWorkflowHardTerminal("running", "failed")).toBe(true);
    expect(isFrontDeskWorkflowHardTerminal(null, "error")).toBe(true);
    expect(isFrontDeskWorkflowHardTerminal("running", "running")).toBe(false);

    expect(isFailedWorkflowStatus("failed")).toBe(true);
    expect(isFailedWorkflowStatus("error")).toBe(true);
    expect(isFailedWorkflowStatus("cancelled")).toBe(false);
    expect(isFailedWorkflowStatus("completed")).toBe(false);
    expect(isFailedWorkflowStatus("running")).toBe(false);
  });

  it("keeps actively running workflows hot unless paused on pending interactive card or stopped", () => {
    expect(
      shouldShowFrontDeskHotBubble({
        workflowStatus: "running",
        isStreaming: false,
      }),
    ).toBe(true);
    expect(
      shouldShowFrontDeskHotBubble({
        workflowStatus: "running",
        hasPendingInteractiveCard: true,
      }),
    ).toBe(false);
    expect(
      shouldShowFrontDeskHotBubble({
        workflowStatus: "running",
        isStopped: true,
      }),
    ).toBe(false);
    expect(
      shouldShowFrontDeskHotBubble({
        workflowStatus: "completed",
        isStreaming: false,
      }),
    ).toBe(false);
  });

  it("collapses intermediate narration in a running unified chain while keeping pending interactive cards visible", () => {
    const intermediatePlan = {
      id: "m1",
      kind: "plan",
      running: false,
      actionCard: null,
      liveTaskCard: null,
    };
    const pendingLoginCard = {
      id: "m2",
      kind: "login",
      running: false,
      actionCard: { status: "pending" },
      liveTaskCard: null,
    };
    const pendingApprovalWorkflow = {
      id: "m3",
      kind: "approval",
      running: false,
      actionCard: null,
      liveTaskCard: { phase: "awaiting_approval", approvalGate: { status: "waiting" } },
    };
    const runningChild = {
      id: "m4",
      kind: "worker",
      running: true,
      actionCard: null,
      liveTaskCard: { phase: "running" },
    };

    const res = partitionUnifiedChainForFrontDesk(
      [intermediatePlan, pendingLoginCard, pendingApprovalWorkflow, runningChild],
      {
        attachLiveTail: false,
        isItemRunning: (item) => item.running,
        isItemPendingInteractive: (item) => hasPendingInteractiveCard(item),
      },
    );

    expect(res.collapseToChainHotBubble).toBe(true);
    expect(res.visiblePendingInteractiveItems.map((i) => i.id)).toEqual(["m2", "m3"]);
  });

  it("renders consolidated cold result cleanly once all children settle or fail", () => {
    const intermediatePlan = {
      id: "m1",
      running: false,
      actionCard: null,
      liveTaskCard: null,
    };
    const failedWorkflow = {
      id: "m2",
      running: shouldShowFrontDeskHotBubble({
        workflowStatus: "failed",
        isStreaming: true,
        activeWorkflowStepCount: 2,
      }),
      actionCard: null,
      liveTaskCard: { phase: "failed" },
    };

    const res = partitionUnifiedChainForFrontDesk([intermediatePlan, failedWorkflow], {
      attachLiveTail: false,
      isItemRunning: (item) => item.running,
      isItemPendingInteractive: (item) => hasPendingInteractiveCard(item),
    });

    expect(res.collapseToChainHotBubble).toBe(false);
    expect(res.visiblePendingInteractiveItems).toEqual([]);
  });
});

describe("Front-desk dispatch -> immediate cooldown while background workflow runs (frontDeskStatus.ts)", () => {
  it("shows StatusHotBubble while the front-desk turn itself is streaming or has no final reply yet", () => {
    // Still thinking / dispatching with no reply text yet
    expect(
      shouldShowFrontDeskHotBubble({
        isStreaming: true,
        hasCompletedReplyText: false,
        workflowStatus: "dispatching",
        taskLineStatus: "running",
      }),
    ).toBe(true);

    // Partial ack reply still actively streaming -> stays in StatusHotBubble until stream ends
    expect(
      shouldShowFrontDeskHotBubble({
        isStreaming: true,
        hasCompletedReplyText: true,
        workflowStatus: "running",
        taskLineStatus: "running",
      }),
    ).toBe(true);

    // No final reply text yet while workflow is running
    expect(
      shouldShowFrontDeskHotBubble({
        isStreaming: false,
        hasCompletedReplyText: false,
        workflowStatus: "running",
      }),
    ).toBe(true);
  });

  it("cools down immediately once front-desk finishes replying while background workflow/taskLine keeps running", () => {
    const replyText = "已安排给 Milo 处理，后台正在执行，右侧「任务」随时可看进度。你可以接着聊或补充要求。";
    const hasCompletedReplyText = replyText.trim().length > 0;

    // Front-desk turn finished (!isStreaming) with natural reply -> bubble MUST cool down immediately
    expect(
      shouldShowFrontDeskHotBubble({
        workflowStatus: "running",
        taskLineStatus: "running",
        isStreaming: false,
        hasCompletedReplyText,
        activeWorkflowStepCount: 3,
        hasActiveLoop: true,
      }),
    ).toBe(false);

    // Cold reply bubble shows the subtle clickable `后台执行中 · 查看任务 →` task link
    expect(isRunningBackgroundWorkflowStatus("running")).toBe(true);
    expect(isRunningBackgroundWorkflowStatus("dispatching")).toBe(true);
    expect(isRunningBackgroundWorkflowStatus("proposed")).toBe(false);
    expect(isRunningBackgroundWorkflowStatus("completed")).toBe(false);
    expect(
      hasRunningBackgroundTask({
        workflowStatus: "running",
        taskLineStatus: "running",
        activeWorkflowStepCount: 3,
      }),
    ).toBe(true);

    // Unified chain with [running background task_card, completed front-desk ack reply] cools down immediately
    const runningTaskCard = {
      id: "msg_wfcard_1",
      text: "重构登录模块",
      streaming: false,
      completedReply: false,
      running: true,
      actionCard: null,
      liveTaskCard: { phase: "running" },
    };
    const completedAckReply = {
      id: "msg_ack_1",
      text: replyText,
      streaming: false,
      completedReply: true,
      running: false,
      actionCard: null,
      liveTaskCard: null,
    };

    const cooledChain = partitionUnifiedChainForFrontDesk([runningTaskCard, completedAckReply], {
      attachLiveTail: false,
      isItemRunning: (item) => item.running,
      isItemPendingInteractive: (item) => hasPendingInteractiveCard(item),
      isItemStreaming: (item) => item.streaming,
      isItemCompletedReply: (item) => item.completedReply,
    });
    expect(cooledChain.collapseToChainHotBubble).toBe(false);

    // While the ack reply is still streaming, the chain stays collapsed in StatusHotBubble
    const streamingAckReply = { ...completedAckReply, streaming: true, completedReply: false };
    const hotChain = partitionUnifiedChainForFrontDesk([runningTaskCard, streamingAckReply], {
      attachLiveTail: false,
      isItemRunning: (item) => item.running,
      isItemPendingInteractive: (item) => hasPendingInteractiveCard(item),
      isItemStreaming: (item) => item.streaming,
      isItemCompletedReply: (item) => item.completedReply,
    });
    expect(hotChain.collapseToChainHotBubble).toBe(true);
  });

  it("surfaces failed workflow errors immediately and never shows background-running chip", () => {
    expect(isFailedWorkflowStatus("failed")).toBe(true);
    expect(isFailedWorkflowStatus("error")).toBe(true);
    expect(
      shouldShowFrontDeskHotBubble({
        workflowStatus: "failed",
        taskLineStatus: "running",
        isStreaming: true,
        hasCompletedReplyText: false,
        activeWorkflowStepCount: 2,
      }),
    ).toBe(false);
    expect(
      hasRunningBackgroundTask({
        workflowStatus: "failed",
        taskLineStatus: "running",
        activeWorkflowStepCount: 2,
        hasActiveLoop: true,
      }),
    ).toBe(false);
    expect(
      hasRunningBackgroundTask({
        workflowStatus: "running",
        taskLineStatus: "failed",
      }),
    ).toBe(false);
  });
});
