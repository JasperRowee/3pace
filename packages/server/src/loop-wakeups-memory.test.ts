import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { AgentWakeup, LoopRunState, Message } from "@3pace/shared";
import { BUILTIN_AGENTIC_TOOLS, createBuiltinAgenticToolExecutor } from "./ai/runner.ts";
import { ThreePaceStore } from "./db.ts";
import { type RunningThreePaceServer, startThreePaceServer } from "./index.ts";
import { getP2pSyncCoordinator } from "./p2p/sync.ts";
import {
  advanceLoopRound,
  controlThreadLoop,
  getActiveLoopState,
  startThreadLoop,
} from "./runtime/loop-engine.ts";
import { loadUserSettings } from "./runtime/settings-store.ts";
import {
  notifyBotCompletedForWakeups,
  notifyProcessExitedForWakeups,
} from "./runtime/wakeups.ts";
import { TOOL_DESCRIPTORS, invokeRegisteredTool } from "./tool-registry.ts";

describe("Loop Engine, Event-Driven Wakeups, Persistent save_memory, and P2P Preview Sync", () => {
  let tmpDir: string;
  let srv: RunningThreePaceServer;

  async function api<T>(reqPath: string, init?: RequestInit): Promise<{ status: number; data: T }> {
    const res = await fetch(`${srv.baseUrl}${reqPath}`, {
      ...init,
      headers: {
        "Content-Type": "application/json",
        ...(init?.headers ?? {}),
      },
    });
    const data = (await res.json()) as T;
    return { status: res.status, data };
  }

  beforeAll(async () => {
    process.env.THREE_PACE_TEST_MODE = "1";
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "3pace-loop-wkp-mem-"));
    srv = await startThreePaceServer({ port: 0, dataDir: tmpDir });
    const botARes = await api<{ ok: boolean; bot: { id: string } }>("/api/bots", {
      method: "POST",
      body: JSON.stringify({ name: "CoderBot", title: "全栈工程师", engine: "claude", model: "claude-sonnet-4-6" }),
    });
    const botBRes = await api<{ ok: boolean; bot: { id: string } }>("/api/bots", {
      method: "POST",
      body: JSON.stringify({ name: "ReviewBot", title: "架构审查官", engine: "codex", model: "gpt-5.3-codex" }),
    });
    await api("/api/groups", {
      method: "POST",
      body: JSON.stringify({
        name: "持续循环与唤醒测试群",
        memberBotIds: [botARes.data.bot.id, botBRes.data.bot.id],
      }),
    });
  });

  afterAll(async () => {
    await srv.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("1. save_memory persists bot_general, bot_private, and user_profile with automatic deduplication", async () => {
    expect(TOOL_DESCRIPTORS.some((t) => t.name === "save_memory")).toBe(true);
    expect(TOOL_DESCRIPTORS.some((t) => t.name === "schedule_wakeup")).toBe(true);
    expect(BUILTIN_AGENTIC_TOOLS.some((t) => t.function.name === "save_memory")).toBe(true);
    expect(BUILTIN_AGENTIC_TOOLS.some((t) => t.function.name === "schedule_wakeup")).toBe(true);

    const snap0 = srv.store.getSnapshot();
    const bot = snap0.bots[0]!;
    const executor = createBuiltinAgenticToolExecutor(srv.store, tmpDir, true, {
      threadId: bot.dmThreadId,
      bot,
    });

    // Save bot_general via builtin executor
    const r1 = JSON.parse(
      await executor("save_memory", {
        scope: "bot_general",
        content: "项目统一使用 pnpm 和 strict TypeScript",
      }),
    ) as { ok: boolean; deduplicated?: boolean };
    expect(r1.ok).toBe(true);
    expect(r1.deduplicated).toBe(false);

    // Duplicate save should be deduplicated
    const r1Dup = JSON.parse(
      await executor("save_memory", {
        scope: "bot_general",
        content: "项目统一使用 pnpm 和 strict TypeScript",
      }),
    ) as { ok: boolean; deduplicated?: boolean };
    expect(r1Dup.ok).toBe(true);
    expect(r1Dup.deduplicated).toBe(true);

    // Save bot_private via invokeRegisteredTool
    const r2 = invokeRegisteredTool(srv.store, {
      tool: "save_memory",
      botId: bot.id,
      threadId: bot.dmThreadId,
      args: {
        scope: "bot_private",
        content: "主人偏好早上 9 点前不打扰",
      },
    });
    expect(r2.ok).toBe(true);

    // Save user_profile via HTTP internal endpoint
    const r3 = await api<{ ok: boolean; deduplicated?: boolean }>("/api/internal/memory/save", {
      method: "POST",
      body: JSON.stringify({
        scope: "user_profile",
        content: "称呼我为 Sen，回复保持简洁直接",
        botId: bot.id,
      }),
    });
    expect(r3.status).toBe(200);
    expect(r3.data.ok).toBe(true);
    expect(r3.data.deduplicated).toBe(false);

    // Duplicate user_profile save
    const r3Dup = await api<{ ok: boolean; deduplicated?: boolean }>("/api/internal/memory/save", {
      method: "POST",
      body: JSON.stringify({
        scope: "user_profile",
        content: "称呼我为 Sen，回复保持简洁直接",
        botId: bot.id,
      }),
    });
    expect(r3Dup.data.deduplicated).toBe(true);

    const updatedBot = srv.store.getSnapshot().bots.find((b) => b.id === bot.id)!;
    expect(updatedBot.memoryGeneral).toContain("项目统一使用 pnpm 和 strict TypeScript");
    expect(updatedBot.memoryOwnerPrivate).toContain("主人偏好早上 9 点前不打扰");

    const settings = loadUserSettings(srv.store);
    expect(settings.profile.aboutMe).toContain("称呼我为 Sen，回复保持简洁直接");
  });

  it("2. AgentWakeup supports creation, SQLite persistence, cycle detection, on_bot_complete, manual fire, and cancel", async () => {
    const snap = srv.store.getSnapshot();
    const group = snap.groups[0]!;
    const botA = snap.bots[0]!;
    const botB = snap.bots[1]!;
    expect(botA && botB).toBeTruthy();

    // Create wakeup: when botA completes -> wake botB
    const createRes = await api<{ ok: boolean; wakeup?: AgentWakeup }>("/api/wakeups", {
      method: "POST",
      body: JSON.stringify({
        threadId: group.threadId,
        subscriberBotId: botB.id,
        triggerKind: "on_bot_complete",
        targetBotId: botA.id,
        instruction: "A 完成后请立刻接手审查代码",
        createdBy: "user",
      }),
    });
    expect(createRes.status).toBe(200);
    expect(createRes.data.ok).toBe(true);
    const wkpAB = createRes.data.wakeup!;
    expect(wkpAB.status).toBe("pending");
    expect(wkpAB.subscriberBotId).toBe(botB.id);
    expect(wkpAB.targetBotId).toBe(botA.id);

    // Cycle detection: when botB completes -> wake botA MUST be rejected (A -> B -> A)
    const cycleRes = await api<{ ok: boolean; error?: string }>("/api/wakeups", {
      method: "POST",
      body: JSON.stringify({
        threadId: group.threadId,
        subscriberBotId: botA.id,
        triggerKind: "on_bot_complete",
        targetBotId: botB.id,
        instruction: "反向唤醒应被拦截",
      }),
    });
    expect(cycleRes.status).toBe(400);
    expect(cycleRes.data.ok).toBe(false);
    expect(cycleRes.data.error).toContain("循环");

    // Verify SQLite persistence by opening a fresh read-only store instance against the same dataDir
    const reloadStore = new ThreePaceStore(tmpDir);
    expect((reloadStore.getSnapshot().wakeups ?? []).some((w) => w.id === wkpAB.id && w.status === "pending")).toBe(true);
    reloadStore.close();

    // Trigger on_bot_complete for botA -> fires wkpAB and dispatches botB
    const fired = notifyBotCompletedForWakeups(srv.store, group.threadId, botA.id, "已完成核心实现");
    expect(fired.length).toBe(1);
    expect(fired[0]!.id).toBe(wkpAB.id);
    expect(fired[0]!.status).toBe("fired");

    const threadMsgs = srv.store.getSnapshot().messagesByThread[group.threadId] ?? [];
    expect(threadMsgs.some((m) => m.senderBotId === botB.id && m.text.includes("A 完成后请立刻接手审查代码"))).toBe(true);

    // Create a second wakeup (on_process_exit) and test manual fire + idempotency
    const procWkpRes = await api<{ ok: boolean; wakeup?: AgentWakeup }>("/api/wakeups", {
      method: "POST",
      body: JSON.stringify({
        threadId: group.threadId,
        subscriberBotId: botA.id,
        triggerKind: "on_process_exit",
        targetProcessId: "proc_build_1",
        instruction: "构建退出后汇总报错",
      }),
    });
    expect(procWkpRes.status).toBe(200);
    const procWkpId = procWkpRes.data.wakeup!.id;

    const manualFire1 = await api<{ ok: boolean; wakeup?: AgentWakeup; alreadyHandled?: boolean }>(
      `/api/wakeups/${procWkpId}/fire`,
      { method: "POST", body: JSON.stringify({ triggerSummary: "手动触发测试" }) },
    );
    expect(manualFire1.status).toBe(200);
    expect(manualFire1.data.wakeup?.status).toBe("fired");
    expect(manualFire1.data.alreadyHandled).toBeFalsy();

    const manualFire2 = await api<{ ok: boolean; wakeup?: AgentWakeup; alreadyHandled?: boolean }>(
      `/api/wakeups/${procWkpId}/fire`,
      { method: "POST", body: JSON.stringify({}) },
    );
    expect(manualFire2.status).toBe(200);
    expect(manualFire2.data.alreadyHandled).toBe(true);

    // Create a third wakeup and cancel it via DELETE
    const cancelTargetRes = await api<{ ok: boolean; wakeup?: AgentWakeup }>("/api/wakeups", {
      method: "POST",
      body: JSON.stringify({
        threadId: group.threadId,
        subscriberBotId: botA.id,
        triggerKind: "on_process_exit",
        targetProcessId: "proc_cancel_me",
        instruction: "取消测试",
      }),
    });
    const cancelId = cancelTargetRes.data.wakeup!.id;
    const delRes = await api<{ ok: boolean; wakeup?: AgentWakeup }>(`/api/wakeups/${cancelId}`, {
      method: "DELETE",
    });
    expect(delRes.status).toBe(200);
    expect(delRes.data.wakeup?.status).toBe("cancelled");

    // Cancelled wakeup must NOT fire on process exit
    const firedAfterCancel = notifyProcessExitedForWakeups(srv.store, "proc_cancel_me", 0, "done");
    expect(firedAfterCancel.length).toBe(0);
  });

  it("3. LoopRunState lifecycle: start -> nextRound -> 3-round no-progress circuit breaker -> resume/pause/stop without chat spam", async () => {
    const snap = srv.store.getSnapshot();
    const group = snap.groups[0]!;
    const bot = snap.bots[0]!;

    // Persist loopEnabled & loopMaxRounds on group via PATCH
    const patchRes = await api<{ ok: boolean; group: { loopEnabled?: boolean; loopMaxRounds?: number | null } }>(
      `/api/groups/${group.id}`,
      {
        method: "PATCH",
        body: JSON.stringify({ loopEnabled: true, loopMaxRounds: 8 }),
      },
    );
    expect(patchRes.status).toBe(200);
    expect(patchRes.data.group.loopEnabled).toBe(true);
    expect(patchRes.data.group.loopMaxRounds).toBe(8);

    const beforeTaskCardCount = (srv.store.getSnapshot().messagesByThread[group.threadId] ?? []).filter(
      (m) => m.kind === "task_card",
    ).length;

    // Start loop
    const started = startThreadLoop(srv.store, {
      threadId: group.threadId,
      botId: bot.id,
      goalPrompt: "持续优化首屏渲染性能到 < 100ms",
      maxRounds: 8,
    });
    expect(started.loopState.currentRound).toBe(1);
    expect(started.loopState.status).toBe("running");
    expect(started.cardMessageId).toBeTruthy();

    // TaskLine has cardMessageId populated for Jump-to-Bubble
    const tl1 = srv.store.getSnapshot().taskLines.find((t) => t.id === started.taskLineId)!;
    expect(tl1.cardMessageId).toBe(started.cardMessageId);
    expect(tl1.liveTaskCard?.loopState?.currentRound).toBe(1);

    // Round 1: failed -> schedules Round 2
    const r1 = advanceLoopRound(
      srv.store,
      group.threadId,
      { summary: "首轮尝试懒加载，耗时 180ms", metric: "lcp=180ms", status: "failed" },
      { autoDispatch: false },
    );
    expect(r1.ok).toBe(true);
    expect(r1.shouldContinue).toBe(true);
    expect(r1.loopState?.currentRound).toBe(2);
    expect(r1.loopState?.consecutiveNoProgress).toBe(0);

    // Rounds 2, 3, 4: 3 consecutive no_progress -> triggers circuit breaker!
    const r2 = advanceLoopRound(
      srv.store,
      group.threadId,
      { summary: "指标无变化", metric: "lcp=180ms", status: "no_progress" },
      { autoDispatch: false },
    );
    expect(r2.shouldContinue).toBe(true);
    expect(r2.loopState?.consecutiveNoProgress).toBe(1);

    const r3 = advanceLoopRound(
      srv.store,
      group.threadId,
      { summary: "指标仍无变化", metric: "lcp=179ms", status: "no_progress" },
      { autoDispatch: false },
    );
    expect(r3.shouldContinue).toBe(true);
    expect(r3.loopState?.consecutiveNoProgress).toBe(2);

    const r4 = advanceLoopRound(
      srv.store,
      group.threadId,
      { summary: "连续第 3 轮无明显进展", metric: "lcp=180ms", status: "no_progress" },
      { autoDispatch: false },
    );
    expect(r4.ok).toBe(true);
    expect(r4.shouldContinue).toBe(false);
    expect(r4.loopState?.status).toBe("awaiting_approval");
    expect(r4.loopState?.consecutiveNoProgress).toBe(3);
    expect(r4.loopState?.waitingReason).toContain("防空转熔断");

    // Verify ZERO chat spam across all 4 rounds: still exactly ONE new task_card message
    const afterTaskCardCount = (srv.store.getSnapshot().messagesByThread[group.threadId] ?? []).filter(
      (m) => m.kind === "task_card",
    ).length;
    expect(afterTaskCardCount).toBe(beforeTaskCardCount + 1);

    // Pause and stop via HTTP route POST /api/threads/:threadId/loop/control
    const pauseRes = await api<{ ok: boolean; loopState?: LoopRunState }>(
      `/api/threads/${group.threadId}/loop/control`,
      { method: "POST", body: JSON.stringify({ action: "pause" }) },
    );
    expect(pauseRes.status).toBe(200);
    expect(pauseRes.data.loopState?.status).toBe("paused");

    const stopRes = await api<{ ok: boolean; loopState?: LoopRunState }>(
      `/api/threads/${group.threadId}/loop/control`,
      { method: "POST", body: JSON.stringify({ action: "stop" }) },
    );
    expect(stopRes.status).toBe(200);
    expect(stopRes.data.loopState?.status).toBe("stopped");
    expect(getActiveLoopState(srv.store, group.threadId)).toBeNull();

    // Direct helper check for controlThreadLoop on stopped thread returns ok: false
    const afterStop = controlThreadLoop(srv.store, group.threadId, "pause");
    expect(afterStop.ok).toBe(false);
  });

  it("4. P2P handleIncomingEnvelope alreadyExists updates left chat list lastMessagePreview for latest bot message", () => {
    const friendNodeId = "iroh://peer_preview_sync_node_001";
    const friendId = "fr_preview_sync_1";
    const dmThreadId = "thr_dm_preview_sync_1";
    const msgId = "msg_p2p_bot_stream_1";
    const t0 = Date.now() - 5_000;

    srv.store.mutate("seed_p2p_preview_test", (snap) => {
      snap.friends.push({
        id: friendId,
        name: "PeerAlice",
        irohNodeId: friendNodeId,
        status: "online",
        dmThreadId,
        addedAt: t0,
      });
      snap.threads.push({
        id: dmThreadId,
        kind: "friend_dm",
        targetId: friendId,
        title: "PeerAlice",
        pinned: false,
        hidden: false,
        unreadCount: 0,
        lastMessagePreview: "旧消息预览",
        lastMessageAt: t0 - 1_000,
      });
      const initialPlaceholder: Message = {
        id: msgId,
        threadId: dmThreadId,
        role: "bot",
        senderBotId: "bot_remote_alice",
        senderName: "AliceBot",
        kind: "text",
        text: "",
        createdAt: t0,
      };
      snap.messagesByThread[dmThreadId] = [initialPlaceholder];
    });

    const sync = getP2pSyncCoordinator(srv.store, srv.p2p);
    const updatedText = "最终回复：已完成 P2P 同步并更新左侧会话预览！";
    const res = sync.handleIncomingEnvelope({
      version: 1,
      envelopeId: "env_preview_update_1",
      fromNodeId: friendNodeId,
      fromUserId: friendId,
      fromName: "PeerAlice",
      threadId: dmThreadId,
      threadKind: "friend_dm",
      message: {
        id: msgId,
        threadId: dmThreadId,
        role: "bot",
        senderBotId: "bot_remote_alice",
        senderName: "AliceBot",
        kind: "text",
        text: updatedText,
        createdAt: t0 + 2_000,
      },
      sentAt: t0 + 2_000,
      signature: "test_sig",
    });

    expect(res.ok).toBe(true);
    expect(res.deduplicated).toBe(false);

    const snapAfter = srv.store.getSnapshot();
    const updatedMsg = (snapAfter.messagesByThread[dmThreadId] ?? []).find((m) => m.id === msgId);
    const updatedThread = snapAfter.threads.find((t) => t.id === dmThreadId)!;
    expect(updatedMsg?.text).toBe(updatedText);
    expect(updatedThread.lastMessagePreview).toBe(updatedText.slice(0, 120));
    expect(updatedThread.lastMessageAt).toBeGreaterThanOrEqual(t0);
  });
});
