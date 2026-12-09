import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { Bot, LiveTaskCardPayload, Message } from "@3pace/shared";
import { startThreePaceServer, type RunningThreePaceServer } from "../index.ts";
import {
  continueStoppedBotMessage,
  executeGreenlightedPlanForBot,
  isBotGreenlightUnlocked,
  postThreadMessage,
  type ScopedDiscussionChannelState,
  unlockThreadOneShotGreenlight,
} from "../chat-engine.ts";
import { isLocalOwnedBotMessage, P2pSyncCoordinator } from "../p2p/sync.ts";

const tempDirs: string[] = [];
const runningServers: RunningThreePaceServer[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

async function waitFor(predicate: () => boolean, timeoutMs = 4000): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, 15));
  }
  throw new Error("Timed out waiting for condition");
}

afterEach(async () => {
  while (runningServers.length > 0) {
    const srv = runningServers.pop()!;
    await srv.close().catch(() => {});
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  }
});

describe("v070 chat-core server fixes", () => {
  it("1. P2P Local-Bot Authority Iron Rule: sync NEVER overwrites local bot liveTaskCard/text/toolCalls/streaming, and idle sweep heals zombie cards", async () => {
    process.env.THREE_PACE_TEST_MODE = "1";
    const srv = await startThreePaceServer({
      port: 0,
      host: "127.0.0.1",
      dataDir: makeTempDir("3pace-v070-p2p-iron-"),
    });
    runningServers.push(srv);

    const peerNodeId = "iroh://peer-old-version-node-v070";
    const localBot = (
      await (
        await fetch(`${srv.baseUrl}/api/bots`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            name: "LocalLead",
            title: "Lead",
            engine: "claude",
            model: "claude-sonnet-4-5",
          }),
        })
      ).json()
    ).bot as Bot;
    expect(localBot).toBeTruthy();

    const groupRes = (await (
      await fetch(`${srv.baseUrl}/api/groups`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: "P2P本地权威群",
          memberBotIds: [localBot.id],
        }),
      })
    ).json()) as { group: { id: string; threadId: string }; threadId: string };
    const group = { id: groupRes.group.id, threadId: groupRes.threadId };
    const completedCard: LiveTaskCardPayload = {
      taskLineId: "tl_local_completed_1",
      mode: "solo",
      specEnabled: false,
      approvalRequired: false,
      phase: "completed",
      leadBotId: localBot.id,
      title: "本地任务已完成",
      startedAt: Date.now() - 10_000,
      updatedAt: Date.now() - 2_000,
      toolCallCount: 2,
      steps: [{ id: "st_1", title: "分析并修复", status: "done", completedAt: Date.now() - 2_000 }],
    };

    const localMsgId = "msg_local_authority_1";
    const remoteBotId = `remote:${peerNodeId}:bot_peer_1`;

    srv.store.mutate("setup_v070_p2p_authority", (snap) => {
      snap.friends.push({
        id: "fr_v070_peer",
        name: "PeerOld",
        status: "online",
        irohNodeId: peerNodeId,
        dmThreadId: "th_dm_fr_v070_peer",
        addedAt: Date.now(),
      });
      snap.bots.push({
        ...structuredClone(localBot),
        id: remoteBotId,
        name: "RemotePeerBot",
        title: "Remote",
        dmThreadId: "th_dm_remote_v070",
        isRemoteFriendBot: true,
        ownerNodeId: peerNodeId,
      });
      const grp = snap.groups.find((g) => g.id === group.id)!;
      if (!grp.memberFriendIds.includes("fr_v070_peer")) {
        grp.memberFriendIds.push("fr_v070_peer");
      }
      const list = (snap.messagesByThread[group.threadId] ??= []);
      list.push({
        id: localMsgId,
        threadId: group.threadId,
        role: "bot",
        senderBotId: localBot.id,
        senderName: localBot.name,
        kind: "task_card",
        text: "本地最终完成报告",
        liveTaskCard: structuredClone(completedCard),
        toolCalls: [{ id: "tc_local_1", name: "edit_file", status: "done", summary: "edited" }],
        createdAt: Date.now() - 5_000,
      } as Message & { toolCalls?: unknown[]; streaming?: boolean });
    });

    const snapCheck = srv.store.getSnapshot();
    const localMsgBefore = (snapCheck.messagesByThread[group.threadId] ?? []).find((m) => m.id === localMsgId)!;
    expect(isLocalOwnedBotMessage(snapCheck, localMsgBefore)).toBe(true);
    expect(
      isLocalOwnedBotMessage(snapCheck, { role: "bot", senderBotId: remoteBotId }),
    ).toBe(false);
    expect(
      isLocalOwnedBotMessage(snapCheck, { role: "user", senderBotId: undefined }),
    ).toBe(false);

    // Simulate an older peer echoing back `remote_tl_<msgId>` with `phase: "running"`, longer bogus text, streaming: true, and extra toolCalls
    const peerEchoCard: LiveTaskCardPayload = {
      taskLineId: `remote_tl_${localMsgId}`,
      mode: "solo",
      specEnabled: false,
      approvalRequired: false,
      phase: "running",
      leadBotId: localBot.id,
      title: "旧版对端回传的僵尸卡片",
      startedAt: Date.now() - 5_000,
      updatedAt: Date.now(),
      toolCallCount: 5,
      steps: [{ id: "st_echo", title: "running forever", status: "running" }],
    };

    const sync = new P2pSyncCoordinator(srv.store);
    const syncRes = sync.handleIncomingEnvelope({
      fromNodeId: peerNodeId,
      fromName: "PeerOld",
      threadId: group.threadId,
      groupId: group.id,
      threadKind: "group",
      message: {
        id: localMsgId,
        threadId: group.threadId,
        role: "bot",
        senderBotId: localBot.id,
        senderName: localBot.name,
        kind: "task_card",
        text: "本地最终完成报告 — 被对端篡改的更长文本内容不应该覆盖本地权威版本",
        liveTaskCard: peerEchoCard,
        streaming: true,
        toolCalls: [
          { id: "tc_fake_1", name: "bash", status: "running" },
          { id: "tc_fake_2", name: "bash", status: "running" },
        ],
        createdAt: Date.now() - 5_000,
      } as Message & { streaming?: boolean; toolCalls?: unknown[] },
    });
    expect(syncRes.ok).toBe(true);

    // Local bot's message MUST remain completely untouched!
    const localMsgAfter = (srv.store.getSnapshot().messagesByThread[group.threadId] ?? []).find(
      (m) => m.id === localMsgId,
    ) as (Message & { streaming?: boolean; toolCalls?: Array<{ id: string }> }) | undefined;
    expect(localMsgAfter).toBeTruthy();
    expect(localMsgAfter?.liveTaskCard?.taskLineId).toBe("tl_local_completed_1");
    expect(localMsgAfter?.liveTaskCard?.phase).toBe("completed");
    expect(localMsgAfter?.text).toBe("本地最终完成报告");
    expect(localMsgAfter?.streaming).not.toBe(true);
    expect(localMsgAfter?.toolCalls?.map((t) => t.id)).toEqual(["tc_local_1"]);

    // Idle sweep: inject a zombie local bot card (phase: "running", streaming !== true, bot.busy !== true, no running TaskLine)
    const zombieMsgId = "msg_9af55dee";
    srv.store.mutate("inject_zombie_local_card", (snap) => {
      const b = snap.bots.find((x) => x.id === localBot.id)!;
      b.busy = false;
      (snap.messagesByThread[group.threadId] ??= []).push({
        id: zombieMsgId,
        threadId: group.threadId,
        role: "bot",
        senderBotId: localBot.id,
        senderName: localBot.name,
        kind: "task_card",
        text: "已完成但卡片卡住的消息",
        liveTaskCard: {
          taskLineId: `remote_tl_${zombieMsgId}`,
          mode: "solo",
          specEnabled: false,
          approvalRequired: false,
          phase: "running",
          leadBotId: localBot.id,
          title: "僵尸运行卡片",
          startedAt: Date.now() - 60_000,
          updatedAt: Date.now() - 30_000,
          steps: [{ id: "s1", title: "卡住步骤", status: "running" }],
        },
        createdAt: Date.now() - 60_000,
      });
    });

    sync.sweepStaleRemoteBots(Date.now());
    const healedMsg = (srv.store.getSnapshot().messagesByThread[group.threadId] ?? []).find(
      (m) => m.id === zombieMsgId,
    );
    // v073 state-integrity rule: zombie cards with unfinished steps are settled as
    // "cancelled" (reverting "running" steps to "pending"), never falsely stamped "completed".
    expect(healedMsg?.liveTaskCard?.phase).toBe("cancelled");
    expect(healedMsg?.liveTaskCard?.steps?.[0]?.status).toBe("pending");
  });

  it("2. POST /api/threads/:threadId/continue silently resumes original user instruction without creating a fake user message", async () => {
    process.env.THREE_PACE_TEST_MODE = "1";
    const srv = await startThreePaceServer({
      port: 0,
      host: "127.0.0.1",
      dataDir: makeTempDir("3pace-v070-silent-continue-"),
    });
    runningServers.push(srv);

    const lunaBot = (
      await (
        await fetch(`${srv.baseUrl}/api/bots`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            name: "Luna",
            title: "Editor Lead",
            engine: "claude",
            model: "claude-sonnet-4-5",
          }),
        })
      ).json()
    ).bot as Bot;

    const maxBot = (
      await (
        await fetch(`${srv.baseUrl}/api/bots`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            name: "Max",
            title: "Infra",
            engine: "claude",
            model: "claude-sonnet-4-5",
          }),
        })
      ).json()
    ).bot as Bot;

    const grpBody = (await (
      await fetch(`${srv.baseUrl}/api/groups`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: "多Bot并行群",
          memberBotIds: [lunaBot.id, maxBot.id],
        }),
      })
    ).json()) as { threadId: string };
    const threadId = grpBody.threadId;

    const lunaUserMsgId = "msg_user_luna_5editors";
    const lunaStoppedMsgId = "msg_bot_luna_stopped";
    const maxUserMsgId = "msg_user_max_docker";

    srv.store.mutate("seed_group_stopped_turn", (snap) => {
      const list = (snap.messagesByThread[threadId] ??= []);
      list.push(
        {
          id: lunaUserMsgId,
          threadId,
          role: "user",
          senderUserId: snap.me.id,
          senderName: snap.me.name,
          kind: "text",
          text: "@Luna 帮我重构 5 个编辑器并补齐快捷键支持",
          createdAt: Date.now() - 20_000,
        },
        {
          id: lunaStoppedMsgId,
          threadId,
          role: "bot",
          senderBotId: lunaBot.id,
          senderName: lunaBot.name,
          kind: "text",
          text: "已完成第 1 和第 2 个编辑器重构（已手动停止）",
          replyToId: lunaUserMsgId,
          createdAt: Date.now() - 15_000,
        },
        // Newer unrelated topic for another bot in the same group
        {
          id: maxUserMsgId,
          threadId,
          role: "user",
          senderUserId: snap.me.id,
          senderName: snap.me.name,
          kind: "text",
          text: "@Max 顺便排查一下 Docker 镜像体积过大的问题",
          createdAt: Date.now() - 5_000,
        },
      );
    });

    const userMsgCountBefore = (srv.store.getSnapshot().messagesByThread[threadId] ?? []).filter(
      (m) => m.role === "user",
    ).length;

    const res = await fetch(`${srv.baseUrl}/api/threads/${encodeURIComponent(threadId)}/continue`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ messageId: lunaStoppedMsgId }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      ok: boolean;
      threadId: string;
      botId: string;
      continuedFromMessageId: string;
      originalUserMessageId: string | null;
      originalInstruction: string;
      continuationPrompt: string;
    };

    expect(body.ok).toBe(true);
    expect(body.threadId).toBe(threadId);
    expect(body.botId).toBe(lunaBot.id);
    expect(body.continuedFromMessageId).toBe(lunaStoppedMsgId);
    expect(body.originalUserMessageId).toBe(lunaUserMsgId);
    expect(body.originalInstruction).toContain("重构 5 个编辑器");
    expect(body.originalInstruction).not.toContain("Docker");
    expect(body.continuationPrompt).toContain("重构 5 个编辑器");
    expect(body.continuationPrompt).not.toContain("Docker");

    // Verify NO fake user message ("@Luna 继续" etc.) was appended
    const allMsgsAfter = srv.store.getSnapshot().messagesByThread[threadId] ?? [];
    const userMsgsAfter = allMsgsAfter.filter((m) => m.role === "user");
    expect(userMsgsAfter.length).toBe(userMsgCountBefore);
    expect(userMsgsAfter.some((m) => m.text.includes("继续"))).toBe(false);

    // Also verify real async runner path via continueStoppedBotMessage(..., customRunner)
    const observedPrompts: string[] = [];
    const contRes = continueStoppedBotMessage(srv.store, threadId, {
      messageId: lunaStoppedMsgId,
      customRunner: async (ctx) => {
        observedPrompts.push(ctx.userPrompt);
        return "已完成剩余 3 个编辑器重构";
      },
    });
    expect(contRes.ok).toBe(true);
    await waitFor(() => observedPrompts.length === 1);
    expect(observedPrompts[0]).toContain("重构 5 个编辑器");
    expect(observedPrompts[0]).not.toContain("Docker");
    // Still zero new user messages!
    expect(
      (srv.store.getSnapshot().messagesByThread[threadId] ?? []).filter((m) => m.role === "user").length,
    ).toBe(userMsgCountBefore);
  });

  it("3. POST /api/threads/:threadId/greenlight sends explicit execution directive, persists running TaskLine+liveTaskCard, and scopes unlock per botId", async () => {
    process.env.THREE_PACE_TEST_MODE = "1";
    const srv = await startThreePaceServer({
      port: 0,
      host: "127.0.0.1",
      dataDir: makeTempDir("3pace-v070-greenlight-"),
    });
    runningServers.push(srv);

    const botA = (
      await (
        await fetch(`${srv.baseUrl}/api/bots`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            name: "BotA",
            title: "Architect",
            engine: "claude",
            model: "claude-sonnet-4-5",
          }),
        })
      ).json()
    ).bot as Bot;

    const botB = (
      await (
        await fetch(`${srv.baseUrl}/api/bots`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            name: "BotB",
            title: "Reviewer",
            engine: "claude",
            model: "claude-sonnet-4-5",
          }),
        })
      ).json()
    ).bot as Bot;

    const grpBody = (await (
      await fetch(`${srv.baseUrl}/api/groups`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: "开工审批测试群",
          memberBotIds: [botA.id, botB.id],
          discussionState: { enabled: true, style: "free" },
        }),
      })
    ).json()) as { group: { id: string }; threadId: string };
    const threadId = grpBody.threadId;
    const groupId = grpBody.group.id;

    // Part A: Per-bot scoping — unlocking BotA MUST NOT unlock BotB!
    const scopedUnlock = unlockThreadOneShotGreenlight(srv.store, threadId, botA.id);
    expect(scopedUnlock.ok).toBe(true);
    if (scopedUnlock.ok) {
      expect(scopedUnlock.discussionState.oneShotWriteUnlocked).toBe(true);
      expect(scopedUnlock.discussionState.unlockedBotIds).toEqual([botA.id]);
      expect(isBotGreenlightUnlocked(scopedUnlock.discussionState, botA.id)).toBe(true);
      expect(isBotGreenlightUnlocked(scopedUnlock.discussionState, botB.id)).toBe(false);
    }

    const botBObserved: Array<{ readOnly?: boolean }> = [];
    postThreadMessage(
      srv.store,
      threadId,
      { text: "@BotB 你先帮我看看这段逻辑" },
      {
        customRunner: async (ctx) => {
          botBObserved.push({ readOnly: ctx.readOnly });
          return "BotB 只读分析完毕";
        },
      },
    );
    await waitFor(() => botBObserved.length === 1);
    expect(botBObserved[0]?.readOnly).toBe(true);
    // BotA's unlock MUST still be preserved after BotB ran!
    const grpAfterBotB = srv.store.getSnapshot().groups.find((g) => g.id === groupId);
    const discAfterBotB = grpAfterBotB?.discussionState as ScopedDiscussionChannelState | null | undefined;
    expect(discAfterBotB?.unlockedBotIds).toEqual([botA.id]);
    expect(discAfterBotB?.oneShotWriteUnlocked).toBe(true);

    // Part B: Seed BotA's proposal message and click 「开工」 via POST /api/threads/:threadId/greenlight
    const proposalMsgId = "msg_bota_proposal_1";
    srv.store.mutate("seed_bota_proposal", (snap) => {
      (snap.messagesByThread[threadId] ??= []).push({
        id: proposalMsgId,
        threadId,
        role: "bot",
        senderBotId: botA.id,
        senderName: botA.name,
        kind: "text",
        text: "方案：1. 新建 src/auth.ts；2. 补齐 JWT 校验单测。",
        needsStartApproval: true,
        createdAt: Date.now(),
      });
    });

    const glRes = await fetch(`${srv.baseUrl}/api/threads/${encodeURIComponent(threadId)}/greenlight`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ messageId: proposalMsgId, botId: botA.id }),
    });
    expect(glRes.status).toBe(200);
    const glBody = (await glRes.json()) as {
      ok: boolean;
      woken: boolean;
      discussionState: ScopedDiscussionChannelState;
      executionResult?: {
        executionPrompt?: string;
        taskLineId?: string | null;
        botMessages?: Message[];
      };
    };

    expect(glBody.ok).toBe(true);
    expect(glBody.woken).toBe(true);
    expect(glBody.discussionState.oneShotWriteUnlocked).toBe(true);
    expect(glBody.discussionState.unlockedBotIds).toContain(botA.id);

    // Verify explicit execution directive (not raw self-review)
    const directive = glBody.executionResult?.executionPrompt ?? "";
    expect(directive).toContain("用户已点击「开工」正式批准");
    expect(directive).toContain("不要再次点评或复述方案");
    expect(directive).toContain(proposalMsgId);
    expect(directive).toContain("新建 src/auth.ts");

    // Verify running TaskLine + liveTaskCard persisted immediately
    const createdTlId = glBody.executionResult?.taskLineId;
    expect(createdTlId).toBeTruthy();
    const snapAfterGl = srv.store.getSnapshot();
    const persistedTl = (snapAfterGl.taskLines ?? []).find((t) => t.id === createdTlId);
    expect(persistedTl?.status).toBe("running");
    expect(persistedTl?.liveTaskCard?.phase).toBe("running");
    const cardMsg = (snapAfterGl.messagesByThread[threadId] ?? []).find(
      (m) => m.liveTaskCard?.taskLineId === createdTlId,
    );
    expect(cardMsg?.liveTaskCard?.phase).toBe("running");

    // Verify BotA's unlock was automatically cleared so composer doesn't stay stuck on 「已放行本次执行」
    const grpAfterGl = snapAfterGl.groups.find((g) => g.id === groupId);
    const discAfterGl = grpAfterGl?.discussionState as ScopedDiscussionChannelState | null | undefined;
    expect(discAfterGl?.enabled).toBe(true);
    expect(discAfterGl?.oneShotWriteUnlocked).toBe(false);
    expect(discAfterGl?.unlockedBotIds ?? []).toEqual([]);

    // Part C: Verify executeGreenlightedPlanForBot with real customRunner passes readOnly: false & directive & persists liveTaskCard immediately
    unlockThreadOneShotGreenlight(srv.store, threadId, botA.id);
    const observedExec: Array<{ userPrompt: string; readOnly?: boolean }> = [];
    let releaseExec!: () => void;
    const execGate = new Promise<void>((r) => {
      releaseExec = r;
    });

    const execRes = executeGreenlightedPlanForBot(srv.store, threadId, proposalMsgId, botA.id, {
      customRunner: async (ctx) => {
        observedExec.push({ userPrompt: ctx.userPrompt, readOnly: ctx.readOnly });
        await execGate;
        return "已落地 src/auth.ts 并通过全部单测";
      },
    });
    expect(execRes.ok).toBe(true);

    // While in-flight, verify liveTaskCard + running TaskLine are already persisted in store!
    await waitFor(() => observedExec.length === 1);
    expect(observedExec[0]?.readOnly).toBe(false);
    expect(observedExec[0]?.userPrompt).toContain("用户已点击「开工」正式批准");
    expect(observedExec[0]?.userPrompt).toContain("新建 src/auth.ts");
    const midSnap = srv.store.getSnapshot();
    const runningCardInFlight = (midSnap.messagesByThread[threadId] ?? []).find(
      (m) => m.role === "bot" && m.senderBotId === botA.id && m.liveTaskCard?.phase === "running" && m.id !== cardMsg?.id,
    );
    expect(runningCardInFlight).toBeTruthy();

    releaseExec();
    await waitFor(() => {
      const m = (srv.store.getSnapshot().messagesByThread[threadId] ?? []).find(
        (x) => x.id === runningCardInFlight!.id,
      );
      return Boolean(m?.text.includes("已落地 src/auth.ts"));
    });
  });
});
