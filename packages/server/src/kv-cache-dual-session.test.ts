import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { Bot, Group, ThreadSummary } from "@3pace/shared";
import {
  buildSplitPromptContext,
  getActiveWorkerSnapshot,
  stopAllAiRuns,
} from "./ai/runner.ts";
import {
  clearBotTurnQueue,
  getBotTurnQueueLength,
  postThreadMessage,
} from "./chat-engine.ts";
import { ThreePaceStore } from "./db.ts";
import {
  EPHEMERAL_WORKER_STATIC_PREFIX,
  buildWorkerDynamicContext,
  buildWorkerSystemContext,
} from "./runtime/assignments.ts";

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeBot(overrides: Partial<Bot> & { id: string; name: string }): Bot {
  return {
    title: "Specialist Engineer",
    ownerId: "me",
    ownerName: "Sen",
    ownerDeviceName: "Mac",
    engine: "claude",
    model: "claude-sonnet-4-5",
    memoryGeneral: "Prefer TypeScript and concise answers.",
    memoryOwnerPrivate: "",
    systemPrompt: `You are ${overrides.name}, a focused engineering specialist.`,
    callPolicy: {
      allowedCallers: ["*"],
      allowChatAndRead: true,
      allowDocAndSheetWrite: true,
      allowShellExecution: true,
      allowMiniAppWrite: true,
      allowBrowserControl: false,
      allowOsControl: false,
      exposeOwnerPrivateMemoryInGroups: false,
    },
    skillIds: [],
    busy: false,
    currentActivity: null,
    dmThreadId: `th_dm_${overrides.id}`,
    createdAt: 1700000000000,
    ...overrides,
  };
}

function createGroupAndThread(
  store: ThreePaceStore,
  groupId: string,
  groupName: string,
  memberBotIds: string[],
): { groupId: string; threadId: string } {
  const threadId = `th_${groupId}`;
  const now = Date.now();
  store.mutate("test_add_group", (snap) => {
    const grp: Group = {
      id: groupId,
      name: groupName,
      projectId: null,
      memberFriendIds: [],
      memberBotIds,
      defaultResponder: { kind: "auto" },
      threadId,
      createdAt: now,
    };
    const th: ThreadSummary = {
      id: threadId,
      kind: "group",
      targetId: groupId,
      title: groupName,
      subtitle: "",
      pinned: false,
      hidden: false,
      unreadCount: 0,
      lastMessagePreview: "",
      lastMessageAt: now,
    };
    snap.groups.push(grp);
    snap.threads.push(th);
    snap.messagesByThread[threadId] = [];
  });
  return { groupId, threadId };
}

async function waitFor(predicate: () => boolean, timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, 15));
  }
  throw new Error(`waitFor timed out after ${timeoutMs}ms`);
}

describe("KV-Cache Static Prefix Hygiene & Dual-Session Concurrency (v0.6.1)", () => {
  const dirs: string[] = [];

  afterEach(() => {
    stopAllAiRuns();
    while (dirs.length > 0) {
      const dir = dirs.pop()!;
      try {
        fs.rmSync(dir, { recursive: true, force: true });
      } catch {
        // ignore cleanup error
      }
    }
  });

  it("1. Static system prefix is 100% byte-identical for the same specialist bot across groupA and groupB", () => {
    const dir = makeTempDir("3pace-kv-groups-");
    dirs.push(dir);
    const store = new ThreePaceStore(dir);
    const specialist = makeBot({ id: "bot_spec_kv", name: "Taffy" });

    store.mutate("add_specialist", (snap) => {
      snap.bots.push(specialist);
    });

    const grpA = createGroupAndThread(store, "grp_alpha", "Alpha Room", [specialist.id]);
    const grpB = createGroupAndThread(store, "grp_beta", "Beta Room", [specialist.id]);

    const snap = store.getSnapshot();
    const ctxA = buildSplitPromptContext(snap, grpA.threadId, specialist, true, null, store);
    const ctxB = buildSplitPromptContext(snap, grpB.threadId, specialist, true, null, store);

    expect(ctxA.systemPrompt).toContain("[你所在的群聊目录]");
    expect(ctxA.systemPrompt).toContain("Alpha Room (grp_alpha)");
    expect(ctxA.systemPrompt).toContain("Beta Room (grp_beta)");
    expect(ctxA.systemPrompt).not.toContain("[你所在的其他群聊]");
    expect(ctxA.systemPrompt).toBe(ctxB.systemPrompt);
  });

  it("2. Static system prefix is 100% byte-identical between worker and front sessions while front dynamicContext includes active worker snapshot at the tail", () => {
    const dir = makeTempDir("3pace-kv-front-");
    dirs.push(dir);
    const store = new ThreePaceStore(dir);
    const specialist = makeBot({ id: "bot_spec_front", name: "Kroos" });

    store.mutate("add_specialist", (snap) => {
      snap.bots.push(specialist);
    });
    const grp = createGroupAndThread(store, "grp_front_test", "Front Test Room", [specialist.id]);

    const snap = store.getSnapshot();
    const workerCtx = buildSplitPromptContext(
      snap,
      grp.threadId,
      specialist,
      true,
      null,
      store,
      undefined,
      "Implement feature X",
      { sessionRole: "worker" },
    );
    const frontCtx = buildSplitPromptContext(
      snap,
      grp.threadId,
      specialist,
      true,
      null,
      store,
      undefined,
      "Also remember edge case Y",
      {
        sessionRole: "front",
        steeringQueuedForWorker: true,
        workerSnapshot: {
          active: true,
          threadId: grp.threadId,
          startedAt: Date.now() - 12_000,
          currentActivity: "编辑 runner.ts",
          recentTools: ["read_file: runner.ts", "edit_file: runner.ts"],
        },
      },
    );

    // Static trunk MUST be 100% byte-identical
    expect(frontCtx.systemPrompt).toBe(workerCtx.systemPrompt);

    // Dynamic tail for front session contains Front-Desk Fast Reply Mode & Active Worker Snapshot
    const frontMarkerIdx = frontCtx.dynamicContext.indexOf(
      "[Front-Desk Fast Reply Mode & Active Worker Snapshot]",
    );
    const timestampIdx = frontCtx.dynamicContext.indexOf("[Current Turn Timestamp]");
    expect(frontMarkerIdx).toBeGreaterThan(timestampIdx);
    expect(frontCtx.dynamicContext).toContain("编辑 runner.ts");
    expect(frontCtx.dynamicContext).toContain("read_file: runner.ts");
    expect(frontCtx.dynamicContext).toContain("steeringQueuedForWorker: YES");
    expect(workerCtx.dynamicContext).not.toContain(
      "[Front-Desk Fast Reply Mode & Active Worker Snapshot]",
    );
  });

  it("3. Two ephemeral workers with different roles produce 100% byte-identical static system prefixes in buildWorkerSystemContext", () => {
    const sharedProjectMemory = "[Project Memory]\nAlways run pnpm typecheck before finishing.";
    const frontendSys = buildWorkerSystemContext({
      role: "前端工程师",
      fromBotName: "Celine",
      workspaceCwd: "/tmp/ws-frontend",
      projectMemory: sharedProjectMemory,
      executionDigest: "Focus on React components.",
    });
    const backendSys = buildWorkerSystemContext({
      role: "后端工程师",
      fromBotName: "Taffy",
      workspaceCwd: "/tmp/ws-backend",
      projectMemory: sharedProjectMemory,
      executionDigest: "Focus on REST API handlers.",
    });

    expect(frontendSys.startsWith(EPHEMERAL_WORKER_STATIC_PREFIX)).toBe(true);
    expect(frontendSys).toBe(backendSys);
    expect(frontendSys).not.toContain("前端工程师");
    expect(frontendSys).not.toContain("后端工程师");

    const frontendDyn = buildWorkerDynamicContext({
      role: "前端工程师",
      fromBotName: "Celine",
      workspaceCwd: "/tmp/ws-frontend",
      executionDigest: "Focus on React components.",
    });
    const backendDyn = buildWorkerDynamicContext({
      role: "后端工程师",
      fromBotName: "Taffy",
      workspaceCwd: "/tmp/ws-backend",
      executionDigest: "Focus on REST API handlers.",
    });
    expect(frontendDyn).toContain("前端工程师");
    expect(backendDyn).toContain("后端工程师");
    expect(frontendDyn).not.toBe(backendDyn);
  });

  it("4. Personal Assistant (assistantBotId) is NOT blocked by busyElsewhere and dispatches concurrently across threads", async () => {
    const dir = makeTempDir("3pace-assistant-concurrent-");
    dirs.push(dir);
    const store = new ThreePaceStore(dir);

    const assistantBot = makeBot({ id: "bot_celine_test", name: "Celine", title: "Personal Assistant" });
    store.mutate("ensure_assistant", (snap) => {
      snap.bots.push(assistantBot);
      snap.me.assistantBotId = assistantBot.id;
    });

    const grpA = createGroupAndThread(store, "grp_celine_a", "Celine Thread A", [assistantBot.id]);
    const grpB = createGroupAndThread(store, "grp_celine_b", "Celine Thread B", [assistantBot.id]);

    // Also verify Celine's static prompt includes the strengthened orchestrator mandate
    const celineSplit = buildSplitPromptContext(
      store.getSnapshot(),
      grpA.threadId,
      assistantBot,
      true,
      null,
      store,
    );
    expect(celineSplit.systemPrompt).toContain("[Personal Assistant Front-Desk & Orchestrator Mandate]");
    expect(celineSplit.systemPrompt).toContain("spawn_workers");

    let releaseA!: () => void;
    let releaseB!: () => void;
    const startedThreads: string[] = [];

    const runner = async (ctx: {
      threadId: string;
      signal: AbortSignal;
      onDelta: (d: string) => void;
    }) => {
      startedThreads.push(ctx.threadId);
      if (ctx.threadId === grpA.threadId) {
        await new Promise<void>((resolve) => {
          releaseA = resolve;
        });
        return "Reply from Celine in Thread A";
      }
      await new Promise<void>((resolve) => {
        releaseB = resolve;
      });
      return "Reply from Celine in Thread B";
    };

    const resA = postThreadMessage(
      store,
      grpA.threadId,
      { text: `@${assistantBot.name} 在 A 群帮忙看一下状态` },
      { customRunner: runner },
    );
    expect(resA.ok).toBe(true);
    await waitFor(() => startedThreads.includes(grpA.threadId));

    // Confirm assistant is currently marked busy in Thread A
    expect(store.getSnapshot().bots.find((b) => b.id === assistantBot.id)?.busy).toBe(true);

    // Send message in Thread B while Celine is busy in Thread A -> MUST NOT be blocked by busyElsewhere
    const resB = postThreadMessage(
      store,
      grpB.threadId,
      { text: `@${assistantBot.name} 在 B 群也同步一下` },
      { customRunner: runner },
    );
    expect(resB.ok).toBe(true);
    await waitFor(() => startedThreads.includes(grpB.threadId));

    // No "当前正在其他会话忙碌中" dead system message in Thread B
    const msgsB = store.getSnapshot().messagesByThread[grpB.threadId] ?? [];
    expect(msgsB.some((m) => m.role === "system" && m.text.includes("当前正在其他会话忙碌中"))).toBe(
      false,
    );

    // Release Thread B first -> bot MUST remain busy because Thread A is still running
    releaseB();
    await waitFor(() =>
      (store.getSnapshot().messagesByThread[grpB.threadId] ?? []).some(
        (m) => m.role === "bot" && m.text.includes("Reply from Celine in Thread B"),
      ),
    );
    expect(store.getSnapshot().bots.find((b) => b.id === assistantBot.id)?.busy).toBe(true);

    // Release Thread A -> now both finished and bot becomes idle
    releaseA();
    await waitFor(() => !store.getSnapshot().bots.find((b) => b.id === assistantBot.id)?.busy);
  });

  it("5. Busy specialist bot triggers concurrent front session without overwriting or aborting the active worker run (same thread & other thread)", async () => {
    const dir = makeTempDir("3pace-dual-session-");
    dirs.push(dir);
    const store = new ThreePaceStore(dir);
    const specialist = makeBot({ id: "bot_spec_dual", name: "Nova" });

    store.mutate("add_specialist_dual", (snap) => {
      snap.bots.push(specialist);
    });

    const grpA = createGroupAndThread(store, "grp_dual_a", "Dual Room A", [specialist.id]);
    const grpB = createGroupAndThread(store, "grp_dual_b", "Dual Room B", [specialist.id]);

    let releaseWorker1!: () => void;
    const worker1SignalRef: { current: AbortSignal | null } = { current: null };
    const events: Array<{
      threadId: string;
      sessionRole?: "worker" | "front";
      readOnly?: boolean;
      dynamicContext?: string;
      userPrompt: string;
    }> = [];

    const runner = async (ctx: {
      threadId: string;
      signal: AbortSignal;
      onDelta: (d: string) => void;
      userPrompt: string;
      systemContext: string;
      dynamicContext?: string;
      readOnly?: boolean;
      sessionRole?: "worker" | "front";
    }) => {
      events.push({
        threadId: ctx.threadId,
        sessionRole: ctx.sessionRole,
        readOnly: ctx.readOnly,
        dynamicContext: ctx.dynamicContext,
        userPrompt: ctx.userPrompt,
      });

      if (ctx.sessionRole === "front") {
        return `Front-desk quick reply for ${ctx.threadId}`;
      }

      if (ctx.userPrompt.includes("主任务")) {
        worker1SignalRef.current = ctx.signal;
        await new Promise<void>((resolve) => {
          releaseWorker1 = resolve;
        });
        return "Worker main task completed";
      }
      return "Worker queued steering follow-up completed";
    };

    // Start Worker in Thread A
    postThreadMessage(
      store,
      grpA.threadId,
      { text: `@${specialist.name} 执行主任务` },
      { customRunner: runner },
    );
    await waitFor(() => events.length === 1 && events[0]!.sessionRole === "worker");
    expect(getActiveWorkerSnapshot(specialist.id).active).toBe(true);
    expect(getActiveWorkerSnapshot(specialist.id).threadId).toBe(grpA.threadId);

    // Case A: User sends follow-up in the SAME Thread A while Worker is busy
    postThreadMessage(
      store,
      grpA.threadId,
      { text: `@${specialist.name} 顺便补充一个边界条件` },
      { customRunner: runner },
    );

    // Front session must fire immediately & read-only, while follow-up is queued for Worker
    await waitFor(() =>
      events.some((e) => e.sessionRole === "front" && e.threadId === grpA.threadId),
    );
    const frontA = events.find((e) => e.sessionRole === "front" && e.threadId === grpA.threadId)!;
    expect(frontA.readOnly).toBe(true);
    expect(frontA.dynamicContext).toContain(
      "[Front-Desk Fast Reply Mode & Active Worker Snapshot]",
    );
    expect(frontA.dynamicContext).toContain("steeringQueuedForWorker: YES");
    expect(getBotTurnQueueLength(specialist.id)).toBe(1);

    // Wait for Front A to finish -> Worker MUST still be active, NOT aborted, and bot.busy MUST remain true!
    await waitFor(() =>
      (store.getSnapshot().messagesByThread[grpA.threadId] ?? []).some(
        (m) => m.role === "bot" && m.text.includes(`Front-desk quick reply for ${grpA.threadId}`),
      ),
    );
    expect(worker1SignalRef.current?.aborted).toBe(false);
    expect(getActiveWorkerSnapshot(specialist.id).active).toBe(true);
    expect(store.getSnapshot().bots.find((b) => b.id === specialist.id)?.busy).toBe(true);

    // Case B: User sends message in ANOTHER Thread B while Worker is still busy in Thread A
    postThreadMessage(
      store,
      grpB.threadId,
      { text: `@${specialist.name} B 群快速问个问题` },
      { customRunner: runner },
    );
    await waitFor(() =>
      events.some((e) => e.sessionRole === "front" && e.threadId === grpB.threadId),
    );
    const frontB = events.find((e) => e.sessionRole === "front" && e.threadId === grpB.threadId)!;
    expect(frontB.readOnly).toBe(true);
    expect(frontB.dynamicContext).toContain("steeringQueuedForWorker: NO");

    await waitFor(() =>
      (store.getSnapshot().messagesByThread[grpB.threadId] ?? []).some(
        (m) => m.role === "bot" && m.text.includes(`Front-desk quick reply for ${grpB.threadId}`),
      ),
    );
    // No dead busy-elsewhere system message in Thread B
    const msgsB = store.getSnapshot().messagesByThread[grpB.threadId] ?? [];
    expect(msgsB.some((m) => m.role === "system" && m.text.includes("当前正在其他会话忙碌中"))).toBe(
      false,
    );
    // Worker in Thread A is STILL active and NOT aborted
    expect(worker1SignalRef.current?.aborted).toBe(false);
    expect(getActiveWorkerSnapshot(specialist.id).active).toBe(true);

    // Release Worker 1 -> Worker finishes and drains the queued steering follow-up
    releaseWorker1();
    await waitFor(() =>
      (store.getSnapshot().messagesByThread[grpA.threadId] ?? []).some(
        (m) => m.role === "bot" && m.text.includes("Worker queued steering follow-up completed"),
      ),
    );
    await waitFor(() => !store.getSnapshot().bots.find((b) => b.id === specialist.id)?.busy);
    clearBotTurnQueue(store, { botId: specialist.id });
  });
});
