import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type {
  ActionCardPayload,
  AppBootstrapSnapshot,
  Bot,
  DocItem,
  EventTriggerRule,
  Group,
  InterviewQuestion,
  InterviewSession,
  LoopRunState,
  Message,
  MiniAppItem,
  Project,
  ScriptRoutineConfig,
  TaskLineItem,
  TeamCustomPermission,
} from "@3pace/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { THREEPACE_PLATFORM_HANDBOOK, buildSplitPromptContext } from "../ai/runner.ts";
import {
  PROTECTED_APP_BUNDLE_ERROR,
  assertNotProtectedAppBundle,
  isProtectedAppBundlePath,
  resolveSafeMountedFile,
} from "../fs-ops.ts";
import { type RunningThreePaceServer, startThreePaceServer } from "../index.ts";
import {
  advanceLoopRoundWithVerify,
  getActiveLoopsFilePath,
  resumeInterruptedLoopsOnStartup,
  startThreadLoop,
} from "../runtime/loop-engine.ts";

async function api<T>(
  baseUrl: string,
  route: string,
  init?: RequestInit,
): Promise<{ status: number; body: T }> {
  const res = await fetch(`${baseUrl}${route}`, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      ...(init?.headers ?? {}),
    },
  });
  const body = (await res.json()) as T;
  return { status: res.status, body };
}

describe("3pace v0.3.0 Wave 1A backend upgrade", () => {
  let tmpDir: string;
  let srv: RunningThreePaceServer;
  const prevTestMode = process.env.THREE_PACE_TEST_MODE;
  const prevDisableAutoResume = process.env.THREE_PACE_DISABLE_AUTO_RESUME;

  beforeAll(async () => {
    process.env.THREE_PACE_TEST_MODE = "1";
    process.env.THREE_PACE_DISABLE_AUTO_RESUME = "1";
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "3pace-v030-wave1-"));
    srv = await startThreePaceServer({ port: 0, host: "127.0.0.1", dataDir: tmpDir });

    // Seed baseline bot, project, and group in fresh workspace
    const botRes = await api<{ ok: boolean; bot: Bot }>(srv.baseUrl, "/api/bots", {
      method: "POST",
      body: JSON.stringify({ name: "Iris", title: "全栈工程师", engine: "claude", model: "claude-opus-4-6" }),
    });
    const projRes = await api<{ ok: boolean; project: Project }>(srv.baseUrl, "/api/projects", {
      method: "POST",
      body: JSON.stringify({ name: "Wave1 Project", description: "v0.3.0 upgrade", botIds: [botRes.body.bot.id] }),
    });
    await api<{ ok: boolean; group: Group }>(srv.baseUrl, "/api/groups", {
      method: "POST",
      body: JSON.stringify({
        name: "Wave1 Core Group",
        projectId: projRes.body.project.id,
        memberBotIds: [botRes.body.bot.id],
      }),
    });
  });

  afterAll(async () => {
    await srv.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
    if (prevTestMode === undefined) delete process.env.THREE_PACE_TEST_MODE;
    else process.env.THREE_PACE_TEST_MODE = prevTestMode;
    if (prevDisableAutoResume === undefined) delete process.env.THREE_PACE_DISABLE_AUTO_RESUME;
    else process.env.THREE_PACE_DISABLE_AUTO_RESUME = prevDisableAutoResume;
  });

  it("1. Enforces App Bundle Read-Only Guardrail for /Applications/3pace.app", async () => {
    expect(THREEPACE_PLATFORM_HANDBOOK).toContain("/Applications/3pace.app");
    expect(THREEPACE_PLATFORM_HANDBOOK).toContain("read-only");
    expect(isProtectedAppBundlePath("/Applications/3pace.app")).toBe(true);
    expect(isProtectedAppBundlePath("/Applications/3pace.app/Contents/Info.plist")).toBe(true);
    expect(isProtectedAppBundlePath("/tmp/safe-project/file.ts")).toBe(false);

    expect(() => assertNotProtectedAppBundle("/Applications/3pace.app/Contents/Resources/app.asar")).toThrow(
      PROTECTED_APP_BUNDLE_ERROR,
    );

    expect(() =>
      resolveSafeMountedFile(
        { id: "fld_bundle", name: "App", rootPath: "/Applications/3pace.app", addedAt: Date.now() },
        "Contents/Info.plist",
        { write: true },
      ),
    ).toThrow(PROTECTED_APP_BUNDLE_ERROR);

    // HTTP PUT & DELETE routes reject /Applications/3pace.app with 403
    const mounted = await api<{ ok: boolean; folder: { id: string } }>(srv.baseUrl, "/api/folders", {
      method: "POST",
      body: JSON.stringify({ name: "TmpWork", rootPath: tmpDir }),
    });
    expect(mounted.status).toBe(200);
    const folderId = mounted.body.folder.id;

    const putBlocked = await api<{ ok: boolean; error: string }>(
      srv.baseUrl,
      `/api/folders/${folderId}/file`,
      {
        method: "PUT",
        body: JSON.stringify({ path: "/Applications/3pace.app/Contents/Info.plist", content: "hacked" }),
      },
    );
    expect(putBlocked.status).toBe(403);
    expect(putBlocked.body.error).toBe(PROTECTED_APP_BUNDLE_ERROR);

    const delBlocked = await api<{ ok: boolean; error: string }>(
      srv.baseUrl,
      `/api/folders/${folderId}/file`,
      {
        method: "DELETE",
        body: JSON.stringify({ path: "/Applications/3pace.app/Contents/MacOS/3pace" }),
      },
    );
    expect(delBlocked.status).toBe(403);
    expect(delBlocked.body.error).toBe(PROTECTED_APP_BUNDLE_ERROR);
  });

  it("2. Supports 3-State Workflow (none | discuss | execute), zero prompt overhead in none mode, and discuss conflict metadata", async () => {
    const snap0 = srv.store.getSnapshot();
    const bot = snap0.bots[0]!;
    const createdGroup = await api<{ ok: boolean; group: Group; threadId: string }>(srv.baseUrl, "/api/groups", {
      method: "POST",
      body: JSON.stringify({
        name: "3-State Workflow Room",
        memberBotIds: [bot.id],
        workflowTopMode: "none",
      }),
    });
    expect(createdGroup.status).toBe(200);
    const groupId = createdGroup.body.group.id;
    const threadId = createdGroup.body.threadId;
    expect(createdGroup.body.group.workflowTopMode).toBe("none");

    // Even if rhythm/spec flags exist on room, workflowTopMode="none" injects ZERO workflow/rhythm/discussion instructions
    await api(srv.baseUrl, `/api/groups/${groupId}`, {
      method: "PATCH",
      body: JSON.stringify({
        workflowTopMode: "none",
        specEnabled: true,
        requirePlanApproval: true,
        workflowMode: "parallel",
      }),
    });
    const noneCtx = buildSplitPromptContext(srv.store.getSnapshot(), threadId, bot, true, null, srv.store);
    expect(noneCtx.systemPrompt).not.toContain("[Room Workflow Configuration]");
    expect(noneCtx.systemPrompt).not.toContain("[Ticket Split");
    expect(noneCtx.systemPrompt).not.toContain("[Plan Approval Gate");
    expect(noneCtx.systemPrompt).not.toContain("[Read-Only Discussion Mode");

    // Switch room to discuss mode (interview style)
    const patchedDiscuss = await api<{ ok: boolean; group: Group }>(srv.baseUrl, `/api/groups/${groupId}`, {
      method: "PATCH",
      body: JSON.stringify({
        workflowTopMode: "discuss",
        discussionState: { enabled: true, style: "interview" },
      }),
    });
    expect(patchedDiscuss.status).toBe(200);
    expect(patchedDiscuss.body.group.workflowTopMode).toBe("discuss");

    // Sending an obvious write/execution command while in discuss mode emits suggestedSingleTurnUpgrade="execute"
    // WITHOUT changing the room's permanent default
    const writeInDiscuss = await api<{
      ok: boolean;
      suggestedSingleTurnUpgrade?: string;
      botMessages: Message[];
    }>(srv.baseUrl, `/api/threads/${threadId}/messages`, {
      method: "POST",
      body: JSON.stringify({ text: "请帮我修改代码并重构这个模块" }),
    });
    expect(writeInDiscuss.status).toBe(200);
    expect(writeInDiscuss.body.suggestedSingleTurnUpgrade).toBe("execute");
    const roomAfterConflict = srv.store.getSnapshot().groups.find((g) => g.id === groupId)!;
    expect(roomAfterConflict.workflowTopMode).toBe("discuss");

    // Per-turn override to execute does NOT mutate the room's permanent default
    const singleTurnExec = await api<{
      ok: boolean;
      suggestedSingleTurnUpgrade?: string;
    }>(srv.baseUrl, `/api/threads/${threadId}/messages`, {
      method: "POST",
      body: JSON.stringify({ text: "现在帮我创建文件 index.ts", workflowTopMode: "execute" }),
    });
    expect(singleTurnExec.status).toBe(200);
    expect(singleTurnExec.body.suggestedSingleTurnUpgrade).toBeUndefined();
    const roomAfterOverride = srv.store.getSnapshot().groups.find((g) => g.id === groupId)!;
    expect(roomAfterOverride.workflowTopMode).toBe("discuss");

    // Switch room permanently to execute mode -> injects workflow directives cleanly
    await api(srv.baseUrl, `/api/groups/${groupId}`, {
      method: "PATCH",
      body: JSON.stringify({ workflowTopMode: "execute" }),
    });
    const execCtx = buildSplitPromptContext(srv.store.getSnapshot(), threadId, bot, true, null, srv.store);
    expect(execCtx.systemPrompt).toContain("[Room Workflow Configuration]");
    expect(execCtx.systemPrompt).toContain("[Plan Approval Gate");
  });

  it("3. Runs code-driven paginated Interview Engine (<=5 questions/page, answer prune, completion summary & cancel)", async () => {
    const snap = srv.store.getSnapshot();
    const group = snap.groups[0]!;
    const bot = snap.bots[0]!;

    const suppliedQuestions: InterviewQuestion[] = [
      { id: "q1", prompt: "目标定位是什么？", options: ["MVP", "企业级"] },
      { id: "q2", prompt: "需要支持哪些平台？", options: ["仅桌面端 / Web", "桌面 + 移动端"] },
      { id: "q3", prompt: "是否需要外部集成？", options: ["需要", "不需要"] },
      { id: "q4", prompt: "数据存储方式？", options: ["本地 SQLite", "云端 Postgres"] },
      { id: "q5", prompt: "安全级别？", options: ["默认私有", "公开"] },
      { id: "q6", prompt: "移动端离线同步策略是什么？", options: ["增量同步", "全量同步"] },
      { id: "q7", prompt: "最终验收方式？", options: ["自动化测试", "人工验收"] },
    ];

    const started = await api<{
      ok: boolean;
      session: InterviewSession;
      message: Message;
      currentPage: InterviewQuestion[];
      remainingCount: number;
    }>(srv.baseUrl, "/api/interview/start", {
      method: "POST",
      body: JSON.stringify({
        threadId: group.threadId,
        botId: bot.id,
        topic: "v0.3.0 需求对齐",
        questions: suppliedQuestions,
      }),
    });
    expect(started.status).toBe(200);
    expect(started.body.session.pageSize).toBe(5);
    expect(started.body.currentPage.length).toBe(5);
    expect(started.body.remainingCount).toBe(7);
    expect(started.body.message.interviewSession?.id).toBe(started.body.session.id);

    const sessionId = started.body.session.id;

    // Answer page 1 (5 questions), choosing "仅桌面端 / Web" on q2 which makes mobile q6 obsolete -> pruned!
    const page1Res = await api<{
      ok: boolean;
      session: InterviewSession;
      currentPage: InterviewQuestion[];
      remainingCount: number;
      prunedIds: string[];
    }>(srv.baseUrl, `/api/interview/${sessionId}/answer`, {
      method: "POST",
      body: JSON.stringify({
        answers: [
          { questionId: "q1", answer: "MVP" },
          { questionId: "q2", answer: "仅桌面端 / Web" },
          { questionId: "q3", answer: "不需要" },
          { questionId: "q4", answer: "本地 SQLite" },
          { questionId: "q5", answer: "默认私有" },
        ],
      }),
    });
    expect(page1Res.status).toBe(200);
    expect(page1Res.body.prunedIds).toContain("q6");
    expect(page1Res.body.session.status).toBe("active");
    expect(page1Res.body.currentPage.map((q) => q.id)).toEqual(["q7"]);
    expect(page1Res.body.remainingCount).toBe(1);

    // Answer remaining question q7 -> completes interview and synthesizes summaryMarkdown
    const page2Res = await api<{
      ok: boolean;
      session: InterviewSession;
      remainingCount: number;
    }>(srv.baseUrl, `/api/interview/${sessionId}/answer`, {
      method: "POST",
      body: JSON.stringify({
        answers: [{ questionId: "q7", answer: "自动化测试", customText: "覆盖所有新接口" }],
      }),
    });
    expect(page2Res.status).toBe(200);
    expect(page2Res.body.session.status).toBe("completed");
    expect(page2Res.body.remainingCount).toBe(0);
    expect(page2Res.body.session.summaryMarkdown).toContain("v0.3.0 需求对齐");
    expect(page2Res.body.session.summaryMarkdown).toContain("覆盖所有新接口");

    // GET /api/interview/:id returns persisted completed session
    const fetched = await api<{ ok: boolean; session: InterviewSession }>(
      srv.baseUrl,
      `/api/interview/${sessionId}`,
    );
    expect(fetched.status).toBe(200);
    expect(fetched.body.session.status).toBe("completed");

    // Start another interview (auto-generated fallback questions) and cancel it
    const autoStarted = await api<{ ok: boolean; session: InterviewSession; currentPage: InterviewQuestion[] }>(
      srv.baseUrl,
      "/api/interview/start",
      {
        method: "POST",
        body: JSON.stringify({ threadId: group.threadId, botId: bot.id, topic: "测试取消流程" }),
      },
    );
    expect(autoStarted.status).toBe(200);
    expect(autoStarted.body.currentPage.length).toBeLessThanOrEqual(5);

    const cancelled = await api<{ ok: boolean; session: InterviewSession }>(
      srv.baseUrl,
      `/api/interview/${autoStarted.body.session.id}/cancel`,
      { method: "POST", body: JSON.stringify({}) },
    );
    expect(cancelled.status).toBe(200);
    expect(cancelled.body.session.status).toBe("cancelled");
  });

  it("4. Loop Engine 2.0 verifyCommand execution, checkpoint persistence, active-jobs & prepare-restart", async () => {
    const snap = srv.store.getSnapshot();
    const bot = snap.bots[0]!;
    const grpRes = await api<{ ok: boolean; group: Group; threadId: string }>(srv.baseUrl, "/api/groups", {
      method: "POST",
      body: JSON.stringify({ name: "Loop2 Room", memberBotIds: [bot.id] }),
    });
    const threadId = grpRes.body.threadId;

    // Start loop with failing verifyCommand + intervalMs
    const started = startThreadLoop(srv.store, {
      threadId,
      botId: bot.id,
      goalPrompt: "Fix unit test until verify passes",
      maxRounds: 5,
      verifyCommand: "echo 'fail-check-output' && exit 1",
      intervalMs: 60_000,
    });
    expect(started.loopState.verifyCommand).toBe("echo 'fail-check-output' && exit 1");
    expect(started.loopState.intervalMs).toBe(60_000);
    expect(fs.existsSync(getActiveLoopsFilePath(tmpDir))).toBe(true);

    // Round 1 verifyCommand fails -> records real fail & metric and schedules nextRunAt
    const r1 = await advanceLoopRoundWithVerify(
      srv.store,
      threadId,
      { summary: "Attempt 1", status: "passed" },
      { autoDispatch: false, verifyCwd: tmpDir },
    );
    expect(r1.ok).toBe(true);
    expect(r1.verifyResult?.passed).toBe(false);
    expect(r1.verifyResult?.exitCode).toBe(1);
    expect(r1.shouldContinue).toBe(true);
    expect(r1.loopState?.currentRound).toBe(2);
    expect(r1.loopState?.nextRunAt).toBeTypeOf("number");
    const entry1 = r1.loopState?.ledger.find((e) => e.round === 1);
    expect(entry1?.status).toBe("failed");
    expect(entry1?.metric).toContain("verify=fail (exit 1)");

    // GET /api/runtime/active-jobs detects active loop -> safeToRestart: false
    const jobsBefore = await api<{
      ok: boolean;
      activeLoops: LoopRunState[];
      activeTaskLines: TaskLineItem[];
      activeRuns: unknown[];
      safeToRestart: boolean;
    }>(srv.baseUrl, "/api/runtime/active-jobs");
    expect(jobsBefore.status).toBe(200);
    expect(jobsBefore.body.safeToRestart).toBe(false);
    expect(jobsBefore.body.activeLoops.some((l) => l.id === started.loopState.id)).toBe(true);

    // POST /api/runtime/prepare-restart with mode="wait_round" marks loop interruptedByRestart=true
    // and allows GET /api/runtime/active-jobs to become safeToRestart: true when no active AI run is executing
    const waitPrepRes = await api<{
      ok: boolean;
      mode: string;
      checkpointedLoops: LoopRunState[];
      activeLoopsCount: number;
    }>(srv.baseUrl, "/api/runtime/prepare-restart", {
      method: "POST",
      body: JSON.stringify({ mode: "wait_round" }),
    });
    expect(waitPrepRes.status).toBe(200);
    expect(waitPrepRes.body.mode).toBe("wait_round");
    expect(waitPrepRes.body.checkpointedLoops.some((l) => l.interruptedByRestart === true)).toBe(true);

    const jobsAfterWaitRound = await api<{
      ok: boolean;
      activeLoops: LoopRunState[];
      activeTaskLines: TaskLineItem[];
      activeRuns: unknown[];
      safeToRestart: boolean;
    }>(srv.baseUrl, "/api/runtime/active-jobs");
    expect(jobsAfterWaitRound.status).toBe(200);
    expect(jobsAfterWaitRound.body.activeRuns.length).toBe(0);
    expect(jobsAfterWaitRound.body.activeLoops.some((l) => l.id === started.loopState.id && l.interruptedByRestart)).toBe(
      true,
    );
    expect(jobsAfterWaitRound.body.safeToRestart).toBe(true);

    // POST /api/runtime/prepare-restart marks loop interruptedByRestart=true and persists checkpoint
    const prepRes = await api<{
      ok: boolean;
      mode: string;
      checkpointedLoops: LoopRunState[];
      activeLoopsCount: number;
    }>(srv.baseUrl, "/api/runtime/prepare-restart", {
      method: "POST",
      body: JSON.stringify({ mode: "checkpoint_now" }),
    });
    expect(prepRes.status).toBe(200);
    expect(prepRes.body.checkpointedLoops.some((l) => l.interruptedByRestart === true)).toBe(true);

    const diskRecords = JSON.parse(fs.readFileSync(getActiveLoopsFilePath(tmpDir), "utf8")) as Array<{
      loopState: LoopRunState;
    }>;
    expect(diskRecords.some((r) => r.loopState.id === started.loopState.id && r.loopState.interruptedByRestart)).toBe(
      true,
    );

    // Startup resume detects interrupted loop and clears interruptedByRestart
    const resumed = resumeInterruptedLoopsOnStartup(srv.store);
    expect(resumed.resumedLoopIds).toContain(started.loopState.id);
    const tlAfterResume = srv.store.getSnapshot().taskLines.find((t) => t.id === started.taskLineId)!;
    expect(tlAfterResume.liveTaskCard?.loopState?.interruptedByRestart).toBe(false);

    // Now switch verifyCommand to a passing command and advance -> completes loop!
    srv.store.mutate("set_passing_verify", (s) => {
      const tl = s.taskLines.find((t) => t.id === started.taskLineId);
      if (tl?.liveTaskCard?.loopState) {
        tl.liveTaskCard.loopState.verifyCommand = "echo 'all-green-ok' && exit 0";
      }
    });
    const r2 = await advanceLoopRoundWithVerify(
      srv.store,
      threadId,
      { summary: "Attempt 2", status: "failed" },
      { autoDispatch: false, verifyCwd: tmpDir },
    );
    expect(r2.ok).toBe(true);
    expect(r2.verifyResult?.passed).toBe(true);
    expect(r2.verifyResult?.exitCode).toBe(0);
    expect(r2.loopState?.status).toBe("completed");
    const entry2 = r2.loopState?.ledger.find((e) => e.round === 2);
    expect(entry2?.status).toBe("passed");
    expect(entry2?.metric).toContain("verify=pass (exit 0)");
  });

  it("5. Mid-flight task steering (POST /api/task-cards/:taskLineId/add-task) + parallel git worktree isolation", async () => {
    const snap = srv.store.getSnapshot();
    const group = snap.groups[0]!;
    const bot = snap.bots[0]!;

    // Seed a running TaskLine card
    const taskLineId = "tl_midflight_test_1";
    srv.store.mutate("seed_midflight_card", (s) => {
      const now = Date.now();
      const card = {
        taskLineId,
        mode: "parallel" as const,
        specEnabled: true,
        approvalRequired: false,
        phase: "running" as const,
        leadBotId: bot.id,
        title: "并行发布检查",
        startedAt: now,
        updatedAt: now,
        steps: [{ id: "st_1", title: "检查后端编译", status: "running" as const, startedAt: now }],
      };
      s.taskLines.unshift({
        id: taskLineId,
        threadId: group.threadId,
        title: card.title,
        status: "running",
        leadBotId: bot.id,
        steps: [{ id: "st_1", title: "检查后端编译", status: "running", assigneeName: bot.name }],
        subagents: [],
        liveTaskCard: card,
        updatedAt: now,
      });
      (s.messagesByThread[group.threadId] ??= []).push({
        id: "msg_midflight_card_1",
        threadId: group.threadId,
        role: "bot",
        senderBotId: bot.id,
        senderName: bot.name,
        kind: "task_card",
        text: card.title,
        liveTaskCard: card,
        createdAt: now,
      });
    });

    const added = await api<{
      ok: boolean;
      taskLine: TaskLineItem;
      addedStep: { id: string; title: string };
    }>(srv.baseUrl, `/api/task-cards/${taskLineId}/add-task`, {
      method: "POST",
      body: JSON.stringify({
        title: "补充安全审计子任务",
        assigneeBotId: bot.id,
        description: "检查所有新路由边界与权限校验",
        kind: "security",
      }),
    });
    expect(added.status).toBe(200);
    expect(added.body.ok).toBe(true);
    expect(added.body.taskLine.steps.some((st) => st.title === "补充安全审计子任务")).toBe(true);
    const updatedCardMsg = (srv.store.getSnapshot().messagesByThread[group.threadId] ?? []).find(
      (m) => m.id === "msg_midflight_card_1",
    );
    expect(updatedCardMsg?.liveTaskCard?.steps?.some((st) => st.title === "补充安全审计子任务")).toBe(true);

    // Parallel git worktree auto-isolation on a temp git repo
    const repoDir = fs.mkdtempSync(path.join(os.tmpdir(), "3pace-wt-repo-"));
    try {
      execFileSync("git", ["init"], { cwd: repoDir, stdio: "ignore" });
      execFileSync("git", ["config", "user.name", "Test User"], { cwd: repoDir, stdio: "ignore" });
      execFileSync("git", ["config", "user.email", "test@local"], { cwd: repoDir, stdio: "ignore" });
      fs.writeFileSync(path.join(repoDir, "hello.txt"), "line1\n", "utf8");
      execFileSync("git", ["add", "hello.txt"], { cwd: repoDir, stdio: "ignore" });
      execFileSync("git", ["commit", "-m", "init"], { cwd: repoDir, stdio: "ignore" });

      const alloc = await api<{
        ok: boolean;
        worktree: { id: string; worktreePath: string; branchName: string; taskId: string };
      }>(srv.baseUrl, "/api/worktrees/allocate", {
        method: "POST",
        body: JSON.stringify({ repoPath: repoDir, taskId: taskLineId, label: "worker-1" }),
      });
      expect(alloc.status).toBe(200);
      expect(alloc.body.ok).toBe(true);
      const wt = alloc.body.worktree;
      expect(wt.branchName).toMatch(/^3pace-wt-/);
      expect(fs.existsSync(wt.worktreePath)).toBe(true);

      // Edit file inside isolated worktree (main repo stays untouched)
      fs.writeFileSync(path.join(wt.worktreePath, "hello.txt"), "line1\nline2-from-wt\n", "utf8");
      expect(fs.readFileSync(path.join(repoDir, "hello.txt"), "utf8")).toBe("line1\n");

      const listRes = await api<{ ok: boolean; worktrees: Array<{ id: string; exists: boolean }> }>(
        srv.baseUrl,
        "/api/worktrees",
      );
      expect(listRes.status).toBe(200);
      expect(listRes.body.worktrees.some((w) => w.id === wt.id && w.exists)).toBe(true);

      const diffRes = await api<{ ok: boolean; status: string; diff: string }>(
        srv.baseUrl,
        `/api/worktrees/${wt.id}/diff`,
      );
      expect(diffRes.status).toBe(200);
      expect(diffRes.body.status).toContain("hello.txt");
      expect(diffRes.body.diff).toContain("+line2-from-wt");

      // Merge worktree changes back cleanly
      const mergeRes = await api<{ ok: boolean; merged: boolean; conflict: boolean }>(
        srv.baseUrl,
        `/api/worktrees/${wt.id}/merge`,
        { method: "POST", body: JSON.stringify({ commitMessage: "merge worker-1" }) },
      );
      expect(mergeRes.status).toBe(200);
      expect(mergeRes.body.merged).toBe(true);
      expect(fs.readFileSync(path.join(repoDir, "hello.txt"), "utf8")).toContain("line2-from-wt");

      // Remove worktree & temp branch cleanly
      const delRes = await api<{ ok: boolean; removedId: string }>(
        srv.baseUrl,
        `/api/worktrees/${wt.id}`,
        { method: "DELETE" },
      );
      expect(delRes.status).toBe(200);
      expect(delRes.body.removedId).toBe(wt.id);
      expect(fs.existsSync(wt.worktreePath)).toBe(false);
    } finally {
      fs.rmSync(repoDir, { recursive: true, force: true });
    }
  });

  it("6. Zero-AI Script Routines (exit 0 = silent, exit 1 = Bot alert) & EventTrigger Webhook Receiver", async () => {
    const snap = srv.store.getSnapshot();
    const group = snap.groups[0]!;
    const bot = snap.bots[0]!;

    // Create a passing zero-AI script routine
    const createOk = await api<{ ok: boolean; routine: ScriptRoutineConfig }>(
      srv.baseUrl,
      "/api/script-routines",
      {
        method: "POST",
        body: JSON.stringify({
          name: "Health Check OK",
          schedule: "*/5 * * * *",
          command: "echo 'service-healthy' && exit 0",
          onFailureWakeBotId: bot.id,
          onFailureThreadId: group.threadId,
        }),
      },
    );
    expect(createOk.status).toBe(200);
    const okRoutineId = createOk.body.routine.id;

    const msgCountBeforeOk = (srv.store.getSnapshot().messagesByThread[group.threadId] ?? []).length;
    const runOk = await api<{
      ok: boolean;
      exitCode: number;
      aiTokensUsed: number;
      wokeBot: boolean;
      outputSnippet: string;
    }>(srv.baseUrl, `/api/script-routines/${okRoutineId}/run`, {
      method: "POST",
      body: JSON.stringify({}),
    });
    expect(runOk.status).toBe(200);
    expect(runOk.body.exitCode).toBe(0);
    expect(runOk.body.aiTokensUsed).toBe(0);
    expect(runOk.body.wokeBot).toBe(false);
    expect(runOk.body.outputSnippet).toContain("service-healthy");
    expect((srv.store.getSnapshot().messagesByThread[group.threadId] ?? []).length).toBe(msgCountBeforeOk);

    // Patch command to exit 1 with notifyMode="chat_and_wake" -> posts failure alert in onFailureThreadId
    await api(srv.baseUrl, `/api/script-routines/${okRoutineId}`, {
      method: "PATCH",
      body: JSON.stringify({ command: "echo 'disk-usage-99pct' && exit 1", notifyMode: "chat_and_wake" }),
    });
    const runFail = await api<{
      ok: boolean;
      exitCode: number;
      wokeBot: boolean;
      alertMessage?: Message | null;
    }>(srv.baseUrl, `/api/script-routines/${okRoutineId}/run`, {
      method: "POST",
      body: JSON.stringify({}),
    });
    expect(runFail.status).toBe(200);
    expect(runFail.body.exitCode).toBe(1);
    expect(runFail.body.wokeBot).toBe(true);
    expect(runFail.body.alertMessage?.text).toContain("disk-usage-99pct");
    expect(runFail.body.alertMessage?.text).toContain(`@${bot.name}`);

    // Background scheduler executes matching enabled script routines once per minute (with lastRunAt dedupe)
    const schedRoutineRes = await api<{ ok: boolean; routine: ScriptRoutineConfig }>(
      srv.baseUrl,
      "/api/script-routines",
      {
        method: "POST",
        body: JSON.stringify({
          name: "Scheduled Zero-AI Probe",
          schedule: "* * * * *",
          command: "echo 'scheduled-zero-ai-ok' && exit 0",
        }),
      },
    );
    expect(schedRoutineRes.status).toBe(200);
    const schedRoutineId = schedRoutineRes.body.routine.id;
    const tickTime = new Date();
    await srv.scheduler.tick(tickTime);
    // Wait briefly for the background shell command to finish and update lastRunAt
    let ranRoutine: ScriptRoutineConfig | undefined;
    for (let attempt = 0; attempt < 30; attempt += 1) {
      const listNow = await api<{ ok: boolean; scriptRoutines: ScriptRoutineConfig[] }>(
        srv.baseUrl,
        "/api/script-routines",
      );
      ranRoutine = listNow.body.scriptRoutines.find((r) => r.id === schedRoutineId);
      if (ranRoutine?.lastRunAt) break;
      await new Promise((r) => setTimeout(r, 50));
    }
    expect(ranRoutine?.lastExitCode).toBe(0);
    expect(ranRoutine?.lastOutputSnippet).toContain("scheduled-zero-ai-ok");
    const firstRunAt = ranRoutine?.lastRunAt;
    expect(typeof firstRunAt).toBe("number");
    // Second tick in the same minute must NOT re-run due to per-minute dedupe
    await srv.scheduler.tick(tickTime);
    await new Promise((r) => setTimeout(r, 80));
    const listAfterDupTick = await api<{ ok: boolean; scriptRoutines: ScriptRoutineConfig[] }>(
      srv.baseUrl,
      "/api/script-routines",
    );
    expect(listAfterDupTick.body.scriptRoutines.find((r) => r.id === schedRoutineId)?.lastRunAt).toBe(firstRunAt);

    // EventTrigger CRUD + Webhook receiver with token matching & draftWithApproval ActionCard
    const createdTrig = await api<{ ok: boolean; trigger: EventTriggerRule }>(
      srv.baseUrl,
      "/api/event-triggers",
      {
        method: "POST",
        body: JSON.stringify({
          name: "VIP Customer Email Hook",
          source: "webhook",
          matchFilter: "wh_secret_token_99",
          targetThreadId: group.threadId,
          targetBotId: bot.id,
          draftWithApproval: true,
        }),
      },
    );
    expect(createdTrig.status).toBe(200);
    const trigId = createdTrig.body.trigger.id;

    // Bootstrap snapshot exposes both scriptRoutines and eventTriggers
    const boot = await api<AppBootstrapSnapshot>(srv.baseUrl, "/api/bootstrap");
    expect(boot.status).toBe(200);
    expect(boot.body.scriptRoutines?.some((r) => r.id === okRoutineId)).toBe(true);
    expect(boot.body.eventTriggers?.some((t) => t.id === trigId)).toBe(true);

    // Wrong token -> 403
    const badHook = await api<{ ok: boolean; error: string }>(
      srv.baseUrl,
      `/api/triggers/webhook/${trigId}`,
      {
        method: "POST",
        body: JSON.stringify({ token: "wrong", summary: "spoofed" }),
      },
    );
    expect(badHook.status).toBe(403);

    // Matching token -> posts incoming event + 1-click approval ActionCard
    const goodHook = await api<{
      ok: boolean;
      message: Message;
      actionCard: ActionCardPayload | null;
    }>(srv.baseUrl, `/api/triggers/webhook/${trigId}`, {
      method: "POST",
      headers: { "x-webhook-token": "wh_secret_token_99" },
      body: JSON.stringify({ summary: "VIP 客户询问报价单更新" }),
    });
    expect(goodHook.status).toBe(200);
    expect(goodHook.body.message.text).toContain("VIP 客户询问报价单更新");
    expect(goodHook.body.actionCard?.status).toBe("pending");
    expect(goodHook.body.actionCard?.targetName).toContain("VIP Customer Email Hook");
  });

  it("7. Google Workspace private defaults, /share, /docs/:id/append dedupe, Project customPermissions & Bot customGuardrails", async () => {
    const snap = srv.store.getSnapshot();
    const project = snap.projects[0]!;
    const bot = snap.bots[0]!;
    const group = snap.groups.find((g) => g.projectId === project.id) ?? snap.groups[0]!;

    // POST /api/docs defaults visibility to "private" even when projectId is provided
    const docRes = await api<{ ok: boolean; doc: DocItem }>(srv.baseUrl, "/api/docs", {
      method: "POST",
      body: JSON.stringify({
        title: "Agent Findings Log",
        kind: "doc",
        projectId: project.id,
        content: "# Findings",
      }),
    });
    expect(docRes.status).toBe(200);
    expect(docRes.body.doc.visibility).toBe("private");
    const docId = docRes.body.doc.id;

    // POST /api/docs/:id/share upgrades visibility & accessGrants
    const docShared = await api<{ ok: boolean; doc: DocItem }>(
      srv.baseUrl,
      `/api/docs/${docId}/share`,
      {
        method: "POST",
        body: JSON.stringify({
          visibility: "shared",
          accessGrants: [
            { id: "g_proj_1", targetKind: "project", targetId: project.id, targetName: project.name, access: "write" },
          ],
        }),
      },
    );
    expect(docShared.status).toBe(200);
    expect(docShared.body.doc.visibility).toBe("shared");
    expect(docShared.body.doc.grants.length).toBe(1);

    // POST /api/docs/:id/append appends structured Markdown section & deduplicates repeated appends
    const app1 = await api<{ ok: boolean; doc: DocItem; appended: boolean; deduplicated: boolean }>(
      srv.baseUrl,
      `/api/docs/${docId}/append`,
      {
        method: "POST",
        body: JSON.stringify({
          heading: "Round 1 Finding",
          content: "Prompt cache hit rate improved to 94%.",
          dedupeKey: "round-1-finding",
        }),
      },
    );
    expect(app1.status).toBe(200);
    expect(app1.body.appended).toBe(true);
    expect(app1.body.deduplicated).toBe(false);
    expect(app1.body.doc.content).toContain("## Round 1 Finding");
    expect(app1.body.doc.content).toContain("Prompt cache hit rate improved to 94%.");

    const app2 = await api<{ ok: boolean; doc: DocItem; appended: boolean; deduplicated: boolean }>(
      srv.baseUrl,
      `/api/docs/${docId}/append`,
      {
        method: "POST",
        body: JSON.stringify({
          heading: "Round 1 Finding",
          content: "Prompt cache hit rate improved to 94%.",
          dedupeKey: "round-1-finding",
        }),
      },
    );
    expect(app2.status).toBe(200);
    expect(app2.body.appended).toBe(false);
    expect(app2.body.deduplicated).toBe(true);
    expect(app2.body.doc.content).toBe(app1.body.doc.content);

    // POST /api/mini-apps defaults visibility to "private" and supports /share
    const miniRes = await api<{ ok: boolean; miniApp: MiniAppItem }>(srv.baseUrl, "/api/mini-apps", {
      method: "POST",
      body: JSON.stringify({
        name: "Private Calc Tool",
        kind: "html",
        htmlContent: "<h1>Calc</h1>",
        projectId: project.id,
      }),
    });
    expect(miniRes.status).toBe(200);
    expect(miniRes.body.miniApp.visibility).toBe("private");
    const appId = miniRes.body.miniApp.id;

    const miniShared = await api<{ ok: boolean; miniApp: MiniAppItem }>(
      srv.baseUrl,
      `/api/mini-apps/${appId}/share`,
      {
        method: "POST",
        body: JSON.stringify({
          visibility: "shared",
          accessGrants: [
            { id: "g_ma_1", targetKind: "project", targetId: project.id, targetName: project.name, access: "read" },
          ],
        }),
      },
    );
    expect(miniShared.status).toBe(200);
    expect(miniShared.body.miniApp.visibility).toBe("shared");
    expect(miniShared.body.miniApp.accessGrants?.length).toBe(1);

    // Project customPermissions CRUD (POST, PATCH, DELETE)
    const addPerm = await api<{ ok: boolean; permission: TeamCustomPermission; project: Project }>(
      srv.baseUrl,
      `/api/projects/${project.id}/permissions`,
      {
        method: "POST",
        body: JSON.stringify({
          name: "生产资金转账",
          description: "所有超 1000 USD 的资金划转必须人工确认",
          defaultPolicy: "confirm",
        }),
      },
    );
    expect(addPerm.status).toBe(200);
    expect(addPerm.body.permission.name).toBe("生产资金转账");
    expect(addPerm.body.project.customPermissions?.some((p) => p.id === addPerm.body.permission.id)).toBe(true);

    // Bot customGuardrails via PATCH /api/bots/:id
    const patchedBot = await api<{ ok: boolean; bot: Bot }>(srv.baseUrl, `/api/bots/${bot.id}`, {
      method: "PATCH",
      body: JSON.stringify({
        customGuardrails: [
          { id: "grd_1", name: "禁止删除生产数据库", description: "严禁执行 DROP TABLE", policy: "deny" },
        ],
      }),
    });
    expect(patchedBot.status).toBe(200);
    expect(patchedBot.body.bot.callPolicy.customGuardrails?.[0]?.name).toBe("禁止删除生产数据库");

    // Verify both customPermissions and customGuardrails are injected into Bot system prompt
    const freshSnap = srv.store.getSnapshot();
    const freshBot = freshSnap.bots.find((b) => b.id === bot.id)!;
    const promptCtx = buildSplitPromptContext(freshSnap, group.threadId, freshBot, true, null, srv.store);
    expect(promptCtx.systemPrompt).toContain("生产资金转账");
    expect(promptCtx.systemPrompt).toContain("[Bot Custom Guardrails]");
    expect(promptCtx.systemPrompt).toContain("禁止删除生产数据库");

    // Delete customPermission
    const delPerm = await api<{ ok: boolean; deletedId: string; project: Project }>(
      srv.baseUrl,
      `/api/projects/${project.id}/permissions/${addPerm.body.permission.id}`,
      { method: "DELETE" },
    );
    expect(delPerm.status).toBe(200);
    expect(delPerm.body.project.customPermissions?.some((p) => p.id === addPerm.body.permission.id)).toBe(false);
  });
});
