import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type {
  Bot,
  DocItem,
  Friend,
  Group,
  Message,
  MiniAppItem,
  Project,
  SkillItem,
} from "@3pace/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  buildSystemContext,
  resolveBotAutoApprove,
  resolveThreadExecutionWorkspace,
  startThreadAiRun,
  stopThreadAiRun,
} from "./ai/runner.ts";
import { buildCliEngineArgs, parseCliEvent } from "./ai/stream-exec.ts";
import {
  MAX_BOT_HANDOFF_HOPS,
  clearBotTurnQueue,
  extractBotHandoffTargets,
  extractInvokedSkills,
  extractPerBotTaskInstructions,
  postThreadMessage,
} from "./chat-engine.ts";
import { approveLiveTaskCard } from "./runtime/assignments.ts";
import { ThreePaceStore } from "./db.ts";
import { type RunningThreePaceServer, startThreePaceServer } from "./index.ts";
import { P2pSyncCoordinator } from "./p2p/sync.ts";

function makeBot(id: string, name: string, overrides?: Partial<Bot>): Bot {
  const now = Date.now();
  return {
    id,
    name,
    title: `${name} 专员`,
    ownerId: "user_me",
    ownerName: "Sen",
    ownerDeviceName: "Mac",
    engine: "claude",
    model: "claude-opus-4-6",
    memoryGeneral: "",
    memoryOwnerPrivate: "",
    systemPrompt: `You are ${name}.`,
    callPolicy: {
      allowedCallers: ["*"],
      allowChatAndRead: true,
      allowDocAndSheetWrite: true,
      allowShellExecution: false,
      allowMiniAppWrite: false,
      allowBrowserControl: false,
      exposeOwnerPrivateMemoryInGroups: false,
    },
    skillIds: [],
    busy: false,
    turnPhase: "idle",
    currentActivity: null,
    dmThreadId: `thr_dm_${id}`,
    createdAt: now,
    ...overrides,
  };
}

async function waitForCondition(
  predicate: () => boolean,
  timeoutMs = 3_000,
  intervalMs = 15,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  throw new Error(`Condition not met within ${timeoutMs}ms`);
}

describe("Multi-Bot Collaboration, CLI Execution, Skill Invocation & P2P Project/Profile Sync", () => {
  let tmpDir: string;
  let store: ThreePaceStore;

  beforeEach(() => {
    process.env.THREE_PACE_TEST_MODE = "1";
    process.env.THREE_PACE_DEMO_SEED = "0";
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "3pace-multibot-"));
    store = new ThreePaceStore(tmpDir);
  });

  afterEach(() => {
    clearBotTurnQueue(store);
    store.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("1. builds CLI args with mode/permissions/cwd/addDirs and parses rich agy stream events", () => {
    const dirA = path.join(tmpDir, "workspace-a");
    const dirB = path.join(tmpDir, "workspace-b");
    const missingDir = path.join(tmpDir, "does-not-exist");
    fs.mkdirSync(dirA, { recursive: true });
    fs.mkdirSync(dirB, { recursive: true });

    // antigravity-acp / agy: --dangerously-skip-permissions (unless autoApprove=false), --add-dir for existing dirs
    const agyAutoArgs = buildCliEngineArgs("antigravity-acp", "read pdf", {
      cwd: dirA,
      addDirs: [dirA, dirB, missingDir, dirA],
      autoApprove: true,
      model: "gemini-4-neon",
    });
    expect(agyAutoArgs).toContain("--output-format");
    expect(agyAutoArgs).toContain("stream-json");
    expect(agyAutoArgs).toContain("--dangerously-skip-permissions");
    expect(agyAutoArgs).toContain("--add-dir");
    expect(agyAutoArgs.filter((a) => a === "--add-dir")).toHaveLength(2);
    expect(agyAutoArgs).toContain(dirA);
    expect(agyAutoArgs).toContain(dirB);
    expect(agyAutoArgs).not.toContain(missingDir);
    expect(agyAutoArgs).toContain("--model");

    const agySafeArgs = buildCliEngineArgs("antigravity", "inspect only", {
      addDirs: [dirA],
      autoApprove: false,
    });
    expect(agySafeArgs).not.toContain("--dangerously-skip-permissions");
    expect(agySafeArgs).toContain("--add-dir");

    // codex: --dangerously-bypass-approvals-and-sandbox (autoApprove) vs -s workspace-write (safe) & -C <cwd>
    const codexArgs = buildCliEngineArgs("codex", "fix bug", {
      cwd: dirA,
      addDirs: [dirB, missingDir],
      autoApprove: true,
    });
    expect(codexArgs).toContain("--dangerously-bypass-approvals-and-sandbox");
    expect(codexArgs).toContain("-C");
    expect(codexArgs[codexArgs.indexOf("-C") + 1]).toBe(dirA);
    expect(codexArgs).toContain("--add-dir");
    expect(codexArgs).toContain(dirB);
    expect(codexArgs).not.toContain(missingDir);

    const codexNoAutoArgs = buildCliEngineArgs("codex", "read only", {
      cwd: missingDir,
      autoApprove: false,
    });
    expect(codexNoAutoArgs).not.toContain("--dangerously-bypass-approvals-and-sandbox");
    expect(codexNoAutoArgs).toContain("-s");
    expect(codexNoAutoArgs[codexNoAutoArgs.indexOf("-s") + 1]).toBe("workspace-write");
    expect(codexNoAutoArgs).not.toContain("-C");

    // claude: --permission-mode bypassPermissions / acceptEdits + --add-dir
    const claudeBypass = buildCliEngineArgs("claude", "run tests", {
      addDirs: [dirA, missingDir],
      autoApprove: true,
    });
    expect(claudeBypass).toContain("--permission-mode");
    expect(claudeBypass[claudeBypass.indexOf("--permission-mode") + 1]).toBe("bypassPermissions");
    expect(claudeBypass).toContain("--add-dir");
    expect(claudeBypass).toContain(dirA);
    expect(claudeBypass).not.toContain(missingDir);

    const claudeAcceptEdits = buildCliEngineArgs("claude", "draft doc", {
      addDirs: [dirB],
      autoApprove: false,
    });
    expect(claudeAcceptEdits[claudeAcceptEdits.indexOf("--permission-mode") + 1]).toBe("acceptEdits");
    expect(claudeAcceptEdits).toContain(dirB);

    // Native agy CLI stream-json events (init, step_update tool/text_delta, result)
    expect(
      parseCliEvent(
        "antigravity-acp",
        JSON.stringify({ event: "init", conversation_id: "conv-123", init: { cwd: dirA } }),
      ),
    ).toEqual([
      { kind: "session", sessionId: "conv-123" },
      { kind: "status", statusText: "正在思考…" },
    ]);
    expect(
      parseCliEvent(
        "antigravity-acp",
        JSON.stringify({
          event: "step_update",
          step_update: {
            conversation_id: "conv-123",
            state: "ACTIVE",
            step_type: "tool",
            tool_name: "read_file",
          },
        }),
      ),
    ).toEqual([
      { kind: "session", sessionId: "conv-123" },
      { kind: "status", statusText: "正在调用工具: read_file" },
    ]);
    expect(
      parseCliEvent(
        "antigravity-acp",
        JSON.stringify({
          event: "step_update",
          step_update: {
            conversation_id: "conv-123",
            state: "ACTIVE",
            step_type: "agent_response",
            text_delta: "已核对报价表",
          },
        }),
      ),
    ).toEqual([
      { kind: "session", sessionId: "conv-123" },
      { kind: "text", text: "已核对报价表" },
    ]);
    expect(
      parseCliEvent(
        "antigravity-acp",
        JSON.stringify({
          event: "result",
          result: { conversation_id: "conv-123", status: "SUCCESS", response: "已核对报价表" },
        }),
      ),
    ).toEqual([
      { kind: "session", sessionId: "conv-123" },
      // Final result.response is the complete reply (flagged so the stream merger dedupes it against deltas)
      { kind: "text", text: "已核对报价表", isFullMessage: true },
    ]);

    // Enriched agy parseCliEvent status updates (without leaking thought text into visible reply)
    expect(parseCliEvent("antigravity-acp", JSON.stringify({ type: "tool_call", name: "read_pdf" }))).toEqual([
      { kind: "status", statusText: "正在调用工具: read_pdf" },
    ]);
    expect(parseCliEvent("antigravity-acp", JSON.stringify({ type: "tool_use", tool_name: "run_shell" }))).toEqual([
      { kind: "status", statusText: "正在调用工具: run_shell" },
    ]);
    expect(parseCliEvent("antigravity-acp", JSON.stringify({ type: "function_call", function: { name: "edit_file" } }))).toEqual([
      { kind: "status", statusText: "正在调用工具: edit_file" },
    ]);
    expect(parseCliEvent("antigravity-acp", JSON.stringify({ type: "thinking", text: "secret chain" }))).toEqual([
      { kind: "status", statusText: "正在思考…" },
    ]);
    expect(parseCliEvent("antigravity-acp", JSON.stringify({ type: "thought", thought: "pondering" }))).toEqual([
      { kind: "status", statusText: "正在思考…" },
    ]);
    expect(parseCliEvent("antigravity-acp", JSON.stringify({ type: "step_start", title: "解析财务报表" }))).toEqual([
      { kind: "status", statusText: "正在执行：解析财务报表" },
    ]);
    expect(parseCliEvent("antigravity-acp", JSON.stringify({ type: "status", status: "正在扫描目录" }))).toEqual([
      { kind: "status", statusText: "正在扫描目录" },
    ]);
    const msgEvents = parseCliEvent(
      "antigravity-acp",
      JSON.stringify({
        type: "message",
        status: "正在汇总表格",
        message: {
          content: [
            { type: "thought", text: "internal reasoning must not leak" },
            { type: "tool_use", name: "inspect_sheet" },
            { type: "text", text: "最终答案" },
          ],
        },
      }),
    );
    expect(msgEvents).toContainEqual({ kind: "status", statusText: "正在汇总表格" });
    expect(msgEvents).toContainEqual({ kind: "status", statusText: "正在思考…" });
    expect(msgEvents).toContainEqual({ kind: "status", statusText: "正在调用工具: inspect_sheet" });
    expect(msgEvents).toContainEqual({ kind: "text", text: "最终答案", isFullMessage: true });
    expect(msgEvents.filter((e) => e.kind === "text").map((e) => e.text).join("")).toBe("最终答案");

    // Workspace & callPolicy resolution in runner.ts
    store.mutate("seed_workspace_dirs", (snap) => {
      const now = Date.now();
      snap.projects.push({
        id: "proj_ws",
        name: "WS Project",
        description: "",
        sharedMarkdown: "",
        memberFriendIds: [],
        botIds: [],
        contentPolicy: {
          allowMemberDocEdit: true,
          allowMemberSheetWrite: true,
          allowMemberMiniAppWrite: false,
          allowMemberExport: false,
          allowExternalShare: false,
        },
        createdAt: now,
        updatedAt: now,
      });
      snap.mountedFolders.push({
        id: "fld_ws",
        name: "workspace-a",
        rootPath: dirA,
        projectId: "proj_ws",
        addedAt: now,
      });
      snap.groups.push({
        id: "grp_ws",
        name: "WS Group",
        projectId: "proj_ws",
        memberFriendIds: [],
        memberBotIds: [],
        defaultResponder: { kind: "auto" },
        workflowMode: "chat",
        threadId: "thr_grp_ws",
        createdAt: now,
      });
      snap.threads.push({
        id: "thr_grp_ws",
        kind: "group",
        targetId: "grp_ws",
        title: "WS Group",
        projectId: "proj_ws",
        pinned: false,
        hidden: false,
        unreadCount: 0,
        lastMessagePreview: "",
        lastMessageAt: now,
      });
    });

    const resolved = resolveThreadExecutionWorkspace(store.getSnapshot(), "thr_grp_ws");
    expect(resolved.cwd).toBe(dirA);
    expect(resolved.addDirs).toContain(dirA);

    const readOnlyBot = makeBot("b_ro", "RO", {
      callPolicy: {
        allowedCallers: ["*"],
        allowChatAndRead: true,
        allowDocAndSheetWrite: false,
        allowShellExecution: false,
        allowMiniAppWrite: false,
        allowBrowserControl: false,
        exposeOwnerPrivateMemoryInGroups: false,
      },
    });
    const writerBot = makeBot("b_wr", "WR");
    expect(resolveBotAutoApprove(readOnlyBot)).toBe(false);
    expect(resolveBotAutoApprove(writerBot)).toBe(true);
  });

  it("2. relays Bot-to-Bot @Handoff automatically and enforces self-guard + max-4-hop loop guard", async () => {
    const bots = [
      makeBot("bot_1", "Alpha"),
      makeBot("bot_2", "Beta"),
      makeBot("bot_3", "Gamma"),
      makeBot("bot_4", "Delta"),
      makeBot("bot_5", "Epsilon"),
      makeBot("bot_6", "Zeta"),
    ];
    const outsideBot = makeBot("bot_out", "Outsider");
    const groupId = "grp_handoff";
    const threadId = "thr_grp_handoff";

    store.mutate("seed_handoff_group", (snap) => {
      const now = Date.now();
      snap.bots.push(...bots, outsideBot);
      const group: Group = {
        id: groupId,
        name: "Handoff 协作群",
        memberFriendIds: [],
        memberBotIds: bots.map((b) => b.id),
        defaultResponder: { kind: "bot", botId: "bot_1" },
        recipientRouting: "by_member",
        workflowMode: "chat",
        threadId,
        createdAt: now,
      };
      snap.groups.push(group);
      snap.threads.push({
        id: threadId,
        kind: "group",
        targetId: groupId,
        title: group.name,
        pinned: false,
        hidden: false,
        unreadCount: 0,
        lastMessagePreview: "",
        lastMessageAt: now,
      });
      snap.messagesByThread[threadId] = [];
    });

    // Unit-check extractBotHandoffTargets: never self, ignores emails, ignores non-group bots, preserves order & dedupes
    const snap = store.getSnapshot();
    const grp = snap.groups.find((g) => g.id === groupId)!;
    expect(
      extractBotHandoffTargets(
        snap,
        grp,
        "bot_1",
        "@Alpha 自言自语；邮件 foo@Gamma.com；请 @Beta 先查，再交给 @Gamma 和 @Beta，不要叫 @Outsider",
      ).map((b) => b.id),
    ).toEqual(["bot_2", "bot_3"]);

    // Case A: Bot A -> Bot B -> tries to ping-pong back to @Alpha -> visitedBotIds stops ping-pong!
    const pingPongOrder: string[] = [];
    const receivedPrompts: Record<string, string> = {};
    postThreadMessage(
      store,
      threadId,
      { text: "请分析新模块边界", targetBotId: "bot_1" },
      {
        customRunner: async ({ bot, userPrompt }) => {
          pingPongOrder.push(bot.id);
          receivedPrompts[bot.id] = userPrompt;
          if (bot.id === "bot_1") return "我已完成初审，交给 @Beta 落地实现。";
          if (bot.id === "bot_2") return "实现完成，请 @Alpha 复核一下。";
          return "done";
        },
      },
    );

    await waitForCondition(() => {
      const msgs = store.getSnapshot().messagesByThread[threadId] ?? [];
      return msgs.some((m) => m.senderBotId === "bot_2" && m.text.includes("实现完成"));
    });
    await new Promise((r) => setTimeout(r, 60));

    expect(pingPongOrder).toEqual(["bot_1", "bot_2"]);
    expect(receivedPrompts["bot_2"]).toContain("[来自 @Alpha 的交接]");
    expect(receivedPrompts["bot_2"]).toContain("我已完成初审");

    // Case B: 6-bot chain Alpha -> Beta -> Gamma -> Delta -> Epsilon -> Zeta stops strictly at MAX_BOT_HANDOFF_HOPS (4)
    expect(MAX_BOT_HANDOFF_HOPS).toBe(4);
    const chainOrder: string[] = [];
    const nextMentionByBot: Record<string, string> = {
      bot_1: "第 0 棒完成，转交 @Beta",
      bot_2: "第 1 棒完成，转交 @Gamma",
      bot_3: "第 2 棒完成，转交 @Delta",
      bot_4: "第 3 棒完成，转交 @Epsilon",
      bot_5: "第 4 棒完成，转交 @Zeta",
      bot_6: "不应该执行到第 5 跳！",
    };

    postThreadMessage(
      store,
      threadId,
      { text: "开始多棒接力测试", targetBotId: "bot_1" },
      {
        customRunner: async ({ bot }) => {
          chainOrder.push(bot.id);
          return nextMentionByBot[bot.id] ?? "ok";
        },
      },
    );

    await waitForCondition(() => chainOrder.includes("bot_5"));
    await new Promise((r) => setTimeout(r, 80));

    // Initial turn (bot_1, depth 0) + 4 handoff hops (bot_2..bot_5, depths 1..4); bot_6 MUST NOT run!
    expect(chainOrder).toEqual(["bot_1", "bot_2", "bot_3", "bot_4", "bot_5"]);
    expect(chainOrder).not.toContain("bot_6");

    // Case C: Self-mention never triggers a self-handoff loop
    const selfOrder: string[] = [];
    postThreadMessage(
      store,
      threadId,
      { text: "自检测试", targetBotId: "bot_1" },
      {
        customRunner: async ({ bot }) => {
          selfOrder.push(bot.id);
          return "@Alpha 我自己再检查一遍，完成。";
        },
      },
    );
    await waitForCondition(() => selfOrder.length === 1);
    await new Promise((r) => setTimeout(r, 60));
    expect(selfOrder).toEqual(["bot_1"]);
  });

  it("3. runs parallel dispatch fan-out, true arena multi-bot responses, and live TaskLine lifecycle", async () => {
    const simon = makeBot("bot_lead", "Simon", { title: "统筹主责" });
    const adioo = makeBot("bot_dev", "Adioo", { title: "后端实现", engine: "codex", model: "gpt-5.3-codex" });
    const iris = makeBot("bot_ui", "Iris", { title: "前端交互", engine: "claude", model: "claude-sonnet-4-6" });
    const groupId = "grp_dispatch";
    const threadId = "thr_grp_dispatch";

    store.mutate("seed_dispatch_group", (snap) => {
      const now = Date.now();
      snap.bots.push(simon, adioo, iris);
      snap.groups.push({
        id: groupId,
        name: "派单实战群",
        memberFriendIds: [],
        memberBotIds: [simon.id, adioo.id, iris.id],
        defaultResponder: { kind: "bot", botId: simon.id },
        recipientRouting: "by_member",
        workflowMode: "chat",
        threadId,
        createdAt: now,
      });
      snap.threads.push({
        id: threadId,
        kind: "group",
        targetId: groupId,
        title: "派单实战群",
        pinned: false,
        hidden: false,
        unreadCount: 0,
        lastMessagePreview: "",
        lastMessageAt: now,
      });
      snap.messagesByThread[threadId] = [];
    });

    // Verify per-bot instruction parser
    const parsedMap = extractPerBotTaskInstructions(
      "任务拆解如下：\n1. @Adioo：实现高并发队列与单元测试\n2. @Iris：完善任务悬浮卡片动效",
      [adioo, iris],
    );
    expect(parsedMap.get(adioo.id)).toContain("实现高并发队列与单元测试");
    expect(parsedMap.get(iris.id)).toContain("完善任务悬浮卡片动效");

    // (A) Server-enforced parallel workflow: even when Lead mentions @Adioo and @Iris in a numbered list,
    // fixed group teammates MUST NOT be woken by legacy Bot-to-Bot text handoffs!
    // Instead, server parses the numbered fallback plan, pauses in awaiting_approval (zero bypass),
    // and executes ephemeral workers upon approval.
    const fixedTeammatesWoken: string[] = [];

    postThreadMessage(
      store,
      threadId,
      { text: "请并行推进 v2 协同升级", rhythmId: "parallel" },
      {
        customRunner: async ({ bot }) => {
          if (bot.id !== simon.id) {
            fixedTeammatesWoken.push(bot.id);
          }
          return "拆解并行子任务：\n1. @Adioo：实现后端派单队列\n2. @Iris：更新任务卡片状态";
        },
      },
    );

    await waitForCondition(() => {
      const tl = store.getSnapshot().taskLines.find((t) => t.threadId === threadId);
      return Boolean(tl && tl.status === "waiting_user" && tl.liveTaskCard?.phase === "awaiting_approval");
    });

    // Zero fixed teammates woken, zero leaked bot text bubble!
    expect(fixedTeammatesWoken).toEqual([]);
    const parallelTl = store.getSnapshot().taskLines.find((t) => t.threadId === threadId)!;
    expect(parallelTl.liveTaskCard?.mode).toBe("parallel");
    expect(parallelTl.liveTaskCard?.workers).toHaveLength(2);
    expect(parallelTl.liveTaskCard?.workers?.[0]?.task).toContain("实现后端派单队列");
    expect(parallelTl.liveTaskCard?.workers?.[1]?.task).toContain("更新任务卡片状态");

    const workerRolesRan: string[] = [];
    approveLiveTaskCard(store, parallelTl.id, {
      triggerAsync: true,
      customWorkerRunner: async ({ role }) => {
        workerRolesRan.push(role);
        return `${role} 临时代理已完成`;
      },
      leadCustomRunner: async () => "并行升级已由临时执行代理全部完成并汇总交付。",
    });

    await waitForCondition(() => {
      const tl = store.getSnapshot().taskLines.find((t) => t.id === parallelTl.id);
      return tl?.status === "done";
    });
    expect(workerRolesRan).toHaveLength(2);
    expect(fixedTeammatesWoken).toEqual([]);

    // (B) Server-enforced Blind mode (rhythmId: "blind-pk"): immediately spawns 2-3 distinct contenders
    // as ephemeral workers (NOT waking fixed group teammates!) and attaches blindResult to final message.
    const blindModelsRan = new Set<string>();
    const blindRes = postThreadMessage(
      store,
      threadId,
      { text: "对比三种缓存淘汰架构方案", rhythmId: "blind-pk" },
      {
        customRunner: async ({ bot, userPrompt }) => {
          if (userPrompt.startsWith("[Worker ")) {
            const match = userPrompt.match(/· ([^\]]+)\]/);
            if (match?.[1]) blindModelsRan.add(match[1]);
            return `${match?.[1] ?? "contender"} 的独立盲评架构方案`;
          }
          if (bot.id !== simon.id) {
            fixedTeammatesWoken.push(bot.id);
          }
          return "盲评综合对比结论：推荐方案 A。";
        },
      },
    );

    expect(blindRes.ok).toBe(true);
    await waitForCondition(() => {
      const tl = store.getSnapshot().taskLines.find(
        (t) => t.threadId === threadId && t.liveTaskCard?.mode === "blind",
      );
      return tl?.status === "done";
    });

    expect(fixedTeammatesWoken).toEqual([]);
    expect(blindModelsRan.size).toBeGreaterThanOrEqual(2);
    const blindTl = store.getSnapshot().taskLines.find(
      (t) => t.threadId === threadId && t.liveTaskCard?.mode === "blind",
    )!;
    expect(blindTl.liveTaskCard?.phase).toBe("completed");
    expect(blindTl.liveTaskCard?.blindResult?.rankings?.length).toBeGreaterThanOrEqual(2);
    const finalMsgs = store.getSnapshot().messagesByThread[threadId] ?? [];
    expect(finalMsgs.some((m) => m.kind === "task_card" && m.liveTaskCard?.taskLineId === blindTl.id)).toBe(false);
    expect(finalMsgs.some((m) => m.kind === "text" && Boolean(m.blindResult?.rankings?.length))).toBe(true);

    // (C) Live TaskLine tracking on single turn: running (0/1) -> failed on manual stop
    const stopThreadId = simon.dmThreadId;
    store.mutate("seed_simon_dm", (snap) => {
      snap.threads.push({
        id: stopThreadId,
        kind: "bot_dm",
        targetId: simon.id,
        title: simon.name,
        pinned: false,
        hidden: false,
        unreadCount: 0,
        lastMessagePreview: "",
        lastMessageAt: Date.now(),
      });
      snap.messagesByThread[stopThreadId] = [];
    });

    const dummyMsg: Message = {
      id: "msg_live_stop_1",
      threadId: stopThreadId,
      role: "user",
      senderName: "Sen",
      kind: "text",
      text: "耗时分析任务",
      createdAt: Date.now(),
    };
    startThreadAiRun(store, {
      threadId: stopThreadId,
      bot: simon,
      userMsg: dummyMsg,
      isGroup: false,
      customRunner: ({ signal }) =>
        new Promise((resolve) => {
          signal.addEventListener("abort", () => resolve(""), { once: true });
        }),
    });

    const runningTl = store.getSnapshot().taskLines.find((t) => t.threadId === stopThreadId);
    expect(runningTl).toBeDefined();
    expect(runningTl?.status).toBe("running");
    expect(runningTl?.steps).toHaveLength(1);
    expect(runningTl?.steps.filter((s) => s.status === "done")).toHaveLength(0);

    stopThreadAiRun(store, stopThreadId);
    const failedTl = store.getSnapshot().taskLines.find((t) => t.id === runningTl!.id);
    expect(failedTl?.status).toBe("failed");
  });

  it("4. reliably injects installed /slug and /skill:slug skill instructions into prompt context", async () => {
    const claudeBot = makeBot("bot_claude_sk", "Iris", { engine: "claude", model: "claude-opus-4-6" });
    const gptBot = makeBot("bot_gpt_sk", "Adioo", { engine: "codex", model: "gpt-5.3-codex" });
    const threadId = "thr_skill_test";

    const sqlSkill: SkillItem = {
      id: "sk_sql_audit",
      name: "SQL 性能审计",
      slug: "sql-audit",
      description: "检查慢查询与缺失索引",
      version: "1.0.0",
      author: "3pace",
      installed: true,
      contentMd: "【SQL审计规则】必须检查全表扫描、复合索引最左前缀，并给出 EXPLAIN 建议。\n\n[MODEL_HINT]",
      modelRules: [
        {
          id: "mr_claude",
          targetType: "family",
          targetValue: "claude",
          action: "replace",
          anchorText: "[MODEL_HINT]",
          replacementMd: "Claude 输出要求：按 P0/P1/P2 表格列出整改 SQL。",
        },
        {
          id: "mr_gpt",
          targetType: "family",
          targetValue: "gpt",
          action: "replace",
          anchorText: "[MODEL_HINT]",
          replacementMd: "GPT 输出要求：直接给可执行的 CREATE INDEX 语句。",
        },
      ],
      updatedAt: Date.now(),
    };
    const uninstalledSkill: SkillItem = {
      id: "sk_disabled",
      name: "未安装技能",
      slug: "secret-uninstalled",
      description: "不应被注入",
      version: "1.0.0",
      author: "3pace",
      installed: false,
      contentMd: "SHOULD_NEVER_INJECT",
      updatedAt: Date.now(),
    };
    const thinkingSkill: SkillItem = {
      id: "sk_thinking_plan",
      name: "结构化拆解思维",
      slug: "structured-plan",
      description: "自动思维模块",
      version: "1.0.0",
      author: "3pace",
      installed: true,
      category: "计划",
      contentMd: "【思维模块指令】动手前先列明 3 步最小验收清单。",
      updatedAt: Date.now(),
    };

    store.mutate("seed_skills_fixture", (snap) => {
      const now = Date.now();
      snap.bots.push(claudeBot, gptBot);
      snap.skills.push(sqlSkill, uninstalledSkill, thinkingSkill);
      snap.thinkingPresets = [
        {
          id: "preset_skill_test",
          name: "测试思维预设",
          slotSkillMap: { 计划: thinkingSkill.id },
          updatedAt: now,
        },
      ];
      snap.activeThinkingPresetId = "preset_skill_test";
      snap.groups.push({
        id: "grp_skill_test",
        name: "技能测试群",
        memberFriendIds: [],
        memberBotIds: [claudeBot.id, gptBot.id],
        defaultResponder: { kind: "bot", botId: claudeBot.id },
        recipientRouting: "by_member",
        workflowMode: "chat",
        threadId,
        createdAt: now,
      });
      snap.threads.push({
        id: threadId,
        kind: "group",
        targetId: "grp_skill_test",
        title: "技能测试群",
        pinned: false,
        hidden: false,
        unreadCount: 0,
        lastMessagePreview: "",
        lastMessageAt: now,
      });
      snap.messagesByThread[threadId] = [];
    });

    // Unit-check extractInvokedSkills: supports /slug and /skill:slug, ignores uninstalled & URLs
    const snap = store.getSnapshot();
    expect(extractInvokedSkills(snap, "/sql-audit 检查订单表查询").skills.map((s) => s.id)).toEqual(["sk_sql_audit"]);
    expect(extractInvokedSkills(snap, "请用 /skill:sql-audit 检查慢查询").skills.map((s) => s.id)).toEqual(["sk_sql_audit"]);
    expect(extractInvokedSkills(snap, "/secret-uninstalled 不应触发").skills).toEqual([]);
    expect(extractInvokedSkills(snap, "查看 https://example.com/sql-audit 文档").skills).toEqual([]);

    // End-to-end /slug invocation on Claude bot injects compiled skill instructions + active thinking module!
    let capturedPromptClaude = "";
    let capturedSysClaude = "";
    postThreadMessage(
      store,
      threadId,
      { text: "/sql-audit SELECT * FROM orders WHERE status = 'pending'" },
      {
        customRunner: async ({ userPrompt, systemContext }) => {
          capturedPromptClaude = userPrompt;
          capturedSysClaude = systemContext;
          return "审计完成";
        },
      },
    );
    await waitForCondition(() => capturedPromptClaude.length > 0);
    expect(capturedPromptClaude).toContain("[Manually Invoked Skills");
    expect(capturedPromptClaude).toContain("【SQL审计规则】必须检查全表扫描");
    expect(capturedPromptClaude).toContain("Claude 输出要求：按 P0/P1/P2 表格列出整改 SQL。");
    expect(capturedPromptClaude).not.toContain("GPT 输出要求");
    // Progressive disclosure (v0.5.0): system prompt carries only a 1-line module index + read_skill hint,
    // the full playbook is loaded on demand via `read_skill`.
    expect(capturedSysClaude).toContain("[Active Thinking Modules Index — Progressive Disclosure]");
    expect(capturedSysClaude).toContain("- [计划] (sk_thinking_plan): 自动思维模块");
    expect(capturedSysClaude).toContain("read_skill({ skillId })");
    expect(capturedSysClaude).not.toContain("【思维模块指令】动手前先列明 3 步最小验收清单。");

    // End-to-end @Adioo /skill:sql-audit compiles GPT-specific rule!
    let capturedPromptGpt = "";
    postThreadMessage(
      store,
      threadId,
      { text: "@Adioo /skill:sql-audit 优化用户表查询" },
      {
        customRunner: async ({ userPrompt }) => {
          capturedPromptGpt = userPrompt;
          return "索引方案已生成";
        },
      },
    );
    await waitForCondition(() => capturedPromptGpt.length > 0);
    expect(capturedPromptGpt).toContain("【SQL审计规则】必须检查全表扫描");
    expect(capturedPromptGpt).toContain("GPT 输出要求：直接给可执行的 CREATE INDEX 语句。");
    expect(capturedPromptGpt).not.toContain("Claude 输出要求");

    // Sanity check buildSystemContext also includes thinking module directly
    const directSys = buildSystemContext(store.getSnapshot(), threadId, claudeBot, true, null, store);
    expect(directSys).toContain("- [计划] (sk_thinking_plan): 自动思维模块");
    expect(directSys).not.toContain("【思维模块指令】");
  });

  it("5. syncs Project + Groups + Docs + MiniApps + Inbox on handleIncomingProjectInvite & marks removed on handleIncomingProjectRemove (plus live PATCH /api/projects/:id)", async () => {
    const sync = new P2pSyncCoordinator(store);
    const inviterNodeId = "iroh://peer-alice-node-9001?relay=https%3A%2F%2Frelay.example.com&name=Alice";
    const now = Date.now();

    const sharedBot = makeBot("bot_proj_shared", "ProjBot", { avatarColor: "blue" });
    store.mutate("seed_shared_bot_for_proj", (snap) => {
      snap.bots.push(sharedBot);
      snap.friends.push({
        id: "fr_alice_inviter",
        name: "Alice",
        note: "",
        avatarUrl: null,
        irohNodeId: inviterNodeId,
        status: "online",
        dmThreadId: "thr_dm_fr_alice_inviter",
        addedAt: now,
      });
    });

    const sseReasons: string[] = [];
    const unsub = store.subscribe((evt) => {
      if (evt.type === "snapshot_updated") sseReasons.push(evt.reason);
    });

    const invitePayload = {
      inviter: {
        nodeId: inviterNodeId,
        name: "Alice",
        avatarUrl: "data:image/png;base64,ALICE_AVATAR",
        relayUrl: "https://relay.example.com",
        directAddrs: ["192.168.1.50:9900"],
      },
      project: {
        id: "proj_p2p_team",
        name: "跨境结算 2.0",
        description: "多节点协同结算项目",
        sharedMarkdown: "# 结算规范\n所有变更需留痕。",
        normDocs: [
          {
            id: "norm_p1",
            slot: "项目记忆",
            title: "项目记忆",
            content: "核心目标：T+0 清算",
            alwaysLoad: true,
            order: 0,
            updatedAt: now,
          },
          {
            id: "norm_p2",
            slot: "接口规范",
            title: "接口规范",
            content: "统一幂等键",
            alwaysLoad: true,
            order: 1,
            updatedAt: now,
          },
        ],
        botIds: [sharedBot.id],
      },
      groups: [
        {
          id: "grp_proj_backend",
          name: "后端研发群",
          threadId: "thr_grp_proj_backend",
          projectId: "proj_p2p_team",
          memberBotIds: [sharedBot.id],
        },
        {
          id: "grp_proj_qa",
          name: "测试联调群",
          threadId: "thr_grp_proj_qa",
          projectId: "proj_p2p_team",
          memberBotIds: [sharedBot.id],
        },
      ],
      botProfiles: [
        {
          id: sharedBot.id,
          name: sharedBot.name,
          title: sharedBot.title,
          ownerId: sharedBot.ownerId,
          ownerName: "Alice",
          avatarColor: "emerald",
        },
      ],
      docs: [
        {
          id: "doc_proj_spec",
          title: "结算对账表",
          kind: "sheet" as const,
          ownerId: "user_alice",
          ownerName: "Alice",
          projectId: "proj_p2p_team",
          visibility: "shared" as const,
          grants: [],
          content: "日期,金额\n2026-12-01,5000",
          createdBy: "person" as const,
          createdAt: now,
          updatedAt: now,
        },
      ],
      miniApps: [
        {
          id: "app_proj_dash",
          name: "清算监控台",
          description: "项目监控页",
          kind: "url" as const,
          url: "https://ops.example.com",
          projectId: "proj_p2p_team",
          readDefaultAllow: true,
          writeRequiresConfirmCard: true,
          sessionSignedIn: true,
          updatedAt: now,
        },
      ],
    };

    const invRes = sync.handleIncomingProjectInvite(invitePayload, inviterNodeId);
    expect(invRes.ok).toBe(true);
    expect(invRes.projectId).toBe("proj_p2p_team");
    // Project/team invite never auto-creates or force-joins groups ("拉你进团队 ≠ 进一个群")
    expect(invRes.groupIds).toEqual([]);
    expect(invRes.syncedDocsCount).toBe(1);
    expect(invRes.syncedMiniAppsCount).toBe(1);
    expect(sseReasons).toContain("p2p_project_invite_received");

    const snapAfterInv = store.getSnapshot();
    const syncedProj = snapAfterInv.projects.find((p) => p.id === "proj_p2p_team");
    expect(syncedProj?.name).toBe("跨境结算 2.0");
    expect(syncedProj?.sharedMarkdown).toBe("# 结算规范\n所有变更需留痕。");
    expect(syncedProj?.normDocs?.length).toBe(2);
    expect(snapAfterInv.groups.filter((g) => g.projectId === "proj_p2p_team")).toHaveLength(0);
    expect(snapAfterInv.docs.find((d) => d.id === "doc_proj_spec")?.title).toBe("结算对账表");
    const syncedApp = snapAfterInv.miniApps.find((a) => a.id === "app_proj_dash");
    expect(syncedApp?.name).toBe("清算监控台");
    expect(syncedApp?.sessionSignedIn).toBe(false); // sanitized!
    expect(snapAfterInv.bots.find((b) => b.id === sharedBot.id)?.avatarColor).toBe("emerald");

    const projInbox = (snapAfterInv.inbox ?? []).find(
      (i) => i.projectId === "proj_p2p_team" && i.title === "受邀加入项目「跨境结算 2.0」",
    );
    expect(projInbox).toBeDefined();
    expect(projInbox?.syncedSummary).toContain("1 份文档");
    expect(projInbox?.syncedSummary).toContain("1 个应用");

    // Groups are joined explicitly via handleIncomingGroupInvite
    for (const grp of invitePayload.groups) {
      const grpInv = sync.handleIncomingGroupInvite(
        { inviter: invitePayload.inviter, group: grp, botProfiles: invitePayload.botProfiles },
        inviterNodeId,
      );
      expect(grpInv.ok).toBe(true);
    }
    expect(store.getSnapshot().groups.filter((g) => g.projectId === "proj_p2p_team")).toHaveLength(2);
    expect(store.getSnapshot().threads.some((t) => t.id === "thr_grp_proj_backend")).toBe(true);
    expect(store.getSnapshot().threads.some((t) => t.id === "thr_grp_proj_qa")).toBe(true);

    // Remove from project: marks project groups removedByPeer = true, preserves history, appends system notice & InboxItem
    const remRes = sync.handleIncomingProjectRemove(
      {
        fromNodeId: inviterNodeId,
        fromName: "Alice",
        projectId: "proj_p2p_team",
        projectName: "跨境结算 2.0",
        groupIds: ["grp_proj_backend", "grp_proj_qa"],
      },
      inviterNodeId,
    );
    expect(remRes.ok).toBe(true);
    expect(remRes.removed).toBe(true);
    expect(remRes.affectedGroupIds).toEqual(["grp_proj_backend", "grp_proj_qa"]);

    const snapAfterRem = store.getSnapshot();
    for (const gid of ["grp_proj_backend", "grp_proj_qa"]) {
      const g = snapAfterRem.groups.find((x) => x.id === gid)!;
      expect(g.removedByPeer).toBe(true);
      expect(typeof g.removedAt).toBe("number");
      const msgs = snapAfterRem.messagesByThread[g.threadId] ?? [];
      expect(msgs.some((m) => m.text.includes("邀请你加入了群聊"))).toBe(true); // history preserved
      expect(msgs.some((m) => m.role === "system" && m.text.includes("你已被移出项目「跨境结算 2.0」"))).toBe(true);
    }
    expect(
      (snapAfterRem.inbox ?? []).some(
        (i) => i.kind === "group_removed" && i.projectId === "proj_p2p_team" && i.title === "已移出项目「跨境结算 2.0」",
      ),
    ).toBe(true);

    unsub();
    sync.stopBackgroundPullSync();

    // Live two-server HTTP test for PATCH /api/projects/:projectId member diffing!
    const dirA = fs.mkdtempSync(path.join(os.tmpdir(), "3pace-proj-srvA-"));
    const dirB = fs.mkdtempSync(path.join(os.tmpdir(), "3pace-proj-srvB-"));
    let srvA: RunningThreePaceServer | null = null;
    let srvB: RunningThreePaceServer | null = null;
    try {
      srvA = await startThreePaceServer({ port: 0, host: "127.0.0.1", dataDir: dirA });
      srvB = await startThreePaceServer({ port: 0, host: "127.0.0.1", dataDir: dirB });

      const nodeA = "iroh://server-a-proj-sync-0001";
      const nodeB = "iroh://server-b-proj-sync-0002";

      srvA.store.mutate("setup_srvA_project", (snap) => {
        const ts = Date.now();
        snap.me.name = "OwnerA";
        snap.me.irohNodeId = nodeA;
        snap.friends.push({
          id: "fr_peer_b",
          name: "PeerB",
          note: srvB!.baseUrl, // HTTP fallback URL for P2P transport
          avatarUrl: null,
          irohNodeId: nodeB,
          status: "online",
          dmThreadId: "thr_dm_peer_b",
          addedAt: ts,
        });
        const proj: Project = {
          id: "proj_live_sync",
          name: "实时同步项目",
          description: "跨节点实时项目",
          sharedMarkdown: "# Live Project MD",
          memberFriendIds: [],
          botIds: [],
          contentPolicy: {
            allowMemberDocEdit: true,
            allowMemberSheetWrite: true,
            allowMemberMiniAppWrite: false,
            allowMemberExport: false,
            allowExternalShare: false,
          },
          createdAt: ts,
          updatedAt: ts,
        };
        snap.projects.push(proj);
        snap.groups.push({
          id: "grp_live_sync",
          name: "项目主群",
          projectId: proj.id,
          memberFriendIds: [],
          memberBotIds: [],
          defaultResponder: { kind: "auto" },
          workflowMode: "chat",
          threadId: "thr_grp_live_sync",
          createdAt: ts,
        });
        snap.docs.push({
          id: "doc_live_sync",
          title: "项目路线图",
          kind: "doc",
          ownerId: snap.me.id,
          ownerName: snap.me.name,
          projectId: proj.id,
          visibility: "shared",
          grants: [],
          content: "Q1 Roadmap",
          createdBy: "person",
          createdAt: ts,
          updatedAt: ts,
        } satisfies DocItem);
        snap.miniApps.push({
          id: "app_live_sync",
          name: "项目仪表盘",
          description: "",
          kind: "url",
          url: "https://dash.example.com",
          projectId: proj.id,
          readDefaultAllow: true,
          writeRequiresConfirmCard: true,
          sessionSignedIn: true,
          updatedAt: ts,
        } satisfies MiniAppItem);
      });

      srvB.store.mutate("setup_srvB_node", (snap) => {
        const ts = Date.now();
        snap.me.name = "PeerB";
        snap.me.irohNodeId = nodeB;
        snap.friends.push({
          id: "fr_owner_a",
          name: "OwnerA",
          note: srvA!.baseUrl,
          avatarUrl: null,
          irohNodeId: nodeA,
          status: "online",
          dmThreadId: "thr_dm_owner_a",
          addedAt: ts,
        });
      });

      // Add fr_peer_b via PATCH /api/projects/:projectId -> triggers P2P project-invite to srvB!
      const addRes = await fetch(`${srvA.baseUrl}/api/projects/proj_live_sync`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ memberFriendIds: ["fr_peer_b"] }),
      });
      expect(addRes.status).toBe(200);

      await waitForCondition(() =>
        srvB!.store.getSnapshot().projects.some((p) => p.id === "proj_live_sync"),
      );
      const snapB1 = srvB.store.getSnapshot();
      // Project invite does NOT force-join groups
      expect(snapB1.groups.some((g) => g.id === "grp_live_sync")).toBe(false);
      expect(snapB1.docs.some((d) => d.id === "doc_live_sync")).toBe(true);
      expect(snapB1.miniApps.find((a) => a.id === "app_live_sync")?.sessionSignedIn).toBe(false);

      // Explicitly invite PeerB into the project's group via PATCH /api/groups/:groupId
      const addGrpRes = await fetch(`${srvA.baseUrl}/api/groups/grp_live_sync`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ memberFriendIds: ["fr_peer_b"] }),
      });
      expect(addGrpRes.status).toBe(200);
      await waitForCondition(() =>
        srvB!.store.getSnapshot().groups.some((g) => g.id === "grp_live_sync" && g.projectId === "proj_live_sync"),
      );

      // Remove fr_peer_b via PATCH /api/projects/:projectId -> triggers P2P project-remove to srvB!
      const remHttpRes = await fetch(`${srvA.baseUrl}/api/projects/proj_live_sync`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ memberFriendIds: [] }),
      });
      expect(remHttpRes.status).toBe(200);

      await waitForCondition(
        () => srvB!.store.getSnapshot().groups.find((g) => g.id === "grp_live_sync")?.removedByPeer === true,
      );
      expect(
        (srvB.store.getSnapshot().inbox ?? []).some(
          (i) => i.kind === "group_removed" && i.projectId === "proj_live_sync",
        ),
      ).toBe(true);
    } finally {
      await srvA?.close();
      await srvB?.close();
      fs.rmSync(dirA, { recursive: true, force: true });
      fs.rmSync(dirB, { recursive: true, force: true });
    }
  });

  it("6. updates friend avatarUrl, name, bio & DM title live via handleIncomingProfileUpdate and PATCH /api/me broadcast", async () => {
    const sync = new P2pSyncCoordinator(store);
    const friendNodeId = "iroh://friend-yaki-profile-1234";

    store.mutate("seed_friend_profile_fixture", (snap) => {
      const now = Date.now();
      const friend: Friend = {
        id: "fr_yaki_prof",
        name: "Yaki Old",
        note: "",
        bio: "Old bio",
        avatarUrl: null,
        irohNodeId: friendNodeId,
        status: "online",
        dmThreadId: "thr_dm_yaki_prof",
        addedAt: now,
      };
      snap.friends.push(friend);
      snap.threads.push({
        id: friend.dmThreadId,
        kind: "friend_dm",
        targetId: friend.id,
        title: friend.name,
        pinned: false,
        hidden: false,
        unreadCount: 0,
        lastMessagePreview: "",
        lastMessageAt: now,
      });
    });

    const sseEvents: string[] = [];
    const unsub = store.subscribe((evt) => {
      if (evt.type === "snapshot_updated") sseEvents.push(evt.reason);
    });

    const res = sync.handleIncomingProfileUpdate(
      {
        fromNodeId: friendNodeId,
        name: "Yaki Lin",
        bio: "Design Systems Lead",
        avatarUrl: "data:image/png;base64,REAL_AVATAR_BYTES",
        presence: "focus",
      },
      friendNodeId,
    );

    expect(res.ok).toBe(true);
    expect(res.updated).toBe(true);
    expect(sseEvents).toContain("p2p_profile_updated");

    const snap = store.getSnapshot();
    const updatedFriend = snap.friends.find((f) => f.id === "fr_yaki_prof")!;
    expect(updatedFriend.name).toBe("Yaki Lin");
    expect(updatedFriend.bio).toBe("Design Systems Lead");
    expect(updatedFriend.avatarUrl).toBe("data:image/png;base64,REAL_AVATAR_BYTES");
    expect(snap.threads.find((t) => t.id === "thr_dm_yaki_prof")?.title).toBe("Yaki Lin");

    // Unknown peer update is safely ignored
    const unknownRes = sync.handleIncomingProfileUpdate({
      fromNodeId: "iroh://stranger-9999",
      name: "Stranger",
      bio: "Should not apply",
      avatarUrl: "data:image/png;base64,NOPE",
    });
    expect(unknownRes.ok).toBe(true);
    expect(unknownRes.updated).toBe(false);

    unsub();
    sync.stopBackgroundPullSync();

    // Live two-server PATCH /api/me broadcast test!
    const dirA = fs.mkdtempSync(path.join(os.tmpdir(), "3pace-prof-srvA-"));
    const dirB = fs.mkdtempSync(path.join(os.tmpdir(), "3pace-prof-srvB-"));
    let srvA: RunningThreePaceServer | null = null;
    let srvB: RunningThreePaceServer | null = null;
    try {
      srvA = await startThreePaceServer({ port: 0, host: "127.0.0.1", dataDir: dirA });
      srvB = await startThreePaceServer({ port: 0, host: "127.0.0.1", dataDir: dirB });

      const nodeA = "iroh://live-user-a-profile-001";
      const nodeB = "iroh://live-user-b-profile-002";

      srvA.store.mutate("setup_me_broadcast_A", (s) => {
        const ts = Date.now();
        s.me.name = "Sen Old";
        s.me.irohNodeId = nodeA;
        s.friends.push({
          id: "fr_b_live",
          name: "FriendB",
          note: srvB!.baseUrl,
          avatarUrl: null,
          irohNodeId: nodeB,
          status: "online",
          dmThreadId: "thr_dm_fr_b_live",
          addedAt: ts,
        });
      });

      srvB.store.mutate("setup_me_broadcast_B", (s) => {
        const ts = Date.now();
        s.me.name = "FriendB";
        s.me.irohNodeId = nodeB;
        s.friends.push({
          id: "fr_a_on_b",
          name: "Sen Old",
          note: srvA!.baseUrl,
          bio: "Old",
          avatarUrl: null,
          irohNodeId: nodeA,
          status: "online",
          dmThreadId: "thr_dm_fr_a_on_b",
          addedAt: ts,
        });
        s.threads.push({
          id: "thr_dm_fr_a_on_b",
          kind: "friend_dm",
          targetId: "fr_a_on_b",
          title: "Sen Old",
          pinned: false,
          hidden: false,
          unreadCount: 0,
          lastMessagePreview: "",
          lastMessageAt: ts,
        });
      });

      const patchMeRes = await fetch(`${srvA.baseUrl}/api/me`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: "Sen Updated",
          bio: "Building 3pace P2P",
          avatarUrl: "data:image/png;base64,LIVE_NEW_AVATAR",
          presence: "focus",
        }),
      });
      expect(patchMeRes.status).toBe(200);

      await waitForCondition(
        () => srvB!.store.getSnapshot().friends.find((f) => f.id === "fr_a_on_b")?.name === "Sen Updated",
      );

      const snapB = srvB.store.getSnapshot();
      const friendAOnB = snapB.friends.find((f) => f.id === "fr_a_on_b")!;
      expect(friendAOnB.name).toBe("Sen Updated");
      expect(friendAOnB.bio).toBe("Building 3pace P2P");
      expect(friendAOnB.avatarUrl).toBe("data:image/png;base64,LIVE_NEW_AVATAR");
      expect(snapB.threads.find((t) => t.id === "thr_dm_fr_a_on_b")?.title).toBe("Sen Updated");
    } finally {
      await srvA?.close();
      await srvB?.close();
      fs.rmSync(dirA, { recursive: true, force: true });
      fs.rmSync(dirB, { recursive: true, force: true });
    }
  });
});
