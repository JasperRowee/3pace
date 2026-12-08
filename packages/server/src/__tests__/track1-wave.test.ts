import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { getNativeEffortOptions, mapWorkflowEffortToNative } from "@3pace/shared";
import { startThreePaceServer, type RunningThreePaceServer } from "../index.ts";
import { prepareCollabMcpBridge, resolveNodeBinaryForChild } from "../ai/runner.ts";
import { buildCliEngineArgs } from "../ai/stream-exec.ts";
import { postThreadMessage } from "../chat-engine.ts";
import { startEphemeralWorkflowNetRun } from "../runtime/workflow-net.ts";
import { createScriptRoutine, patchScriptRoutine, runScriptRoutine } from "../runtime/script-routines.ts";
import { shouldSkipMutedGroupNotification } from "../runtime/push-notify.ts";
import {
  appendBrandEmailSignature,
  hasCelineWatchlistKey,
  loadCelineWatchlist,
  resolveBrandEmailSignature,
  upsertCelineWatchlistItem,
} from "../runtime/celine-watchlist.ts";
import { createEmailSendConfirmCard, invokeRegisteredTool } from "../tool-registry.ts";

const runningServers: RunningThreePaceServer[] = [];
const extraHttpServers: http.Server[] = [];
const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

async function seedBotsAndGroup(srv: RunningThreePaceServer) {
  const mkBot = async (name: string) => {
    const res = await fetch(`${srv.baseUrl}/api/bots`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name, engine: "claude", model: "claude-sonnet-4-6" }),
    });
    const json = (await res.json()) as { bot: { id: string; name: string; dmThreadId: string } };
    return json.bot;
  };
  const bot1 = await mkBot("Simon");
  const bot2 = await mkBot("Mingo");
  const grpRes = await fetch(`${srv.baseUrl}/api/groups`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: "Test Group", memberBotIds: [bot1.id, bot2.id] }),
  });
  const grpJson = (await grpRes.json()) as { group: { id: string; threadId: string; memberBotIds: string[] } };
  return { bot1, bot2, group: grpJson.group };
}

afterEach(async () => {
  while (runningServers.length > 0) {
    const srv = runningServers.pop();
    if (srv) await srv.close();
  }
  while (extraHttpServers.length > 0) {
    const srv = extraHttpServers.pop();
    if (srv) {
      await new Promise<void>((resolve) => srv.close(() => resolve()));
    }
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("Track 1 Wave — Server + Shared + Electron Main fixes", () => {
  it("1. Gemini 4 Neon supports xhigh effort without clamping to high", () => {
    const neonOpts = getNativeEffortOptions("antigravity-acp", "gemini-4-neon");
    expect(neonOpts.map((o) => o.value)).toEqual(["low", "medium", "high", "xhigh"]);

    const mapped = mapWorkflowEffortToNative("xhigh", "agy", "gemini-4-neon");
    expect(mapped).toBe("xhigh");

    const agyArgs = buildCliEngineArgs("antigravity-acp", "hello", {
      model: "gemini-4-neon",
      effortLevel: "xhigh",
    });
    const effortIdx = agyArgs.indexOf("--effort");
    expect(effortIdx).toBeGreaterThanOrEqual(0);
    expect(agyArgs[effortIdx + 1]).toBe("xhigh");

    const geminiArgs = buildCliEngineArgs("gemini", "hello", {
      model: "gemini-4-neon",
      effortLevel: "xhigh",
    });
    const gemEffortIdx = geminiArgs.indexOf("--effort");
    expect(gemEffortIdx).toBeGreaterThanOrEqual(0);
    expect(geminiArgs[gemEffortIdx + 1]).toBe("xhigh");
  });

  it("2. resolveNodeBinaryForChild prefers system node and sets ELECTRON_RUN_AS_NODE=1 on fallback", () => {
    const preferred = resolveNodeBinaryForChild({
      candidates: ["/opt/homebrew/bin/node", "/usr/local/bin/node"],
      pathEnv: "",
      execPath: "/Applications/3pace.app/Contents/MacOS/3pace",
      existsSync: (p) => p === "/opt/homebrew/bin/node",
    });
    expect(preferred).toEqual({
      command: "/opt/homebrew/bin/node",
      usesElectronFallback: false,
    });

    const fallback = resolveNodeBinaryForChild({
      candidates: ["/opt/homebrew/bin/node", "/usr/local/bin/node"],
      pathEnv: "/nonexistent/bin",
      execPath: "/Applications/3pace.app/Contents/MacOS/3pace",
      existsSync: () => false,
    });
    expect(fallback).toEqual({
      command: "/Applications/3pace.app/Contents/MacOS/3pace",
      usesElectronFallback: true,
    });

    const tmpDir = makeTempDir("3pace-mcp-fallback-");
    const bridge = prepareCollabMcpBridge(tmpDir, "thr_test", "bot_test", fallback);
    expect(bridge.env.ELECTRON_RUN_AS_NODE).toBe("1");
    expect(bridge.codexConfigOverrides).toContain('mcp_servers.threepace_collab.env.ELECTRON_RUN_AS_NODE="1"');
    expect(bridge.claudeMcpConfigPath).toBeTruthy();
    const writtenJson = JSON.parse(fs.readFileSync(bridge.claudeMcpConfigPath!, "utf8"));
    expect(writtenJson.mcpServers.threepace_collab.command).toBe("/Applications/3pace.app/Contents/MacOS/3pace");
    expect(writtenJson.mcpServers.threepace_collab.env.ELECTRON_RUN_AS_NODE).toBe("1");
  });

  it("3. Mid-flight steering note is NOT injected for unrelated messages, and IS injected for replyToId / @mention / steerTaskLineId", async () => {
    const tmpDir = makeTempDir("3pace-steer-guard-");
    const srv = await startThreePaceServer({ port: 0, dataDir: tmpDir });
    runningServers.push(srv);

    const { bot1: bot, group } = await seedBotsAndGroup(srv);
    const now = Date.now();
    const cardMsgId = "msg_active_card_1";
    const taskLineId = "tl_active_1";

    srv.store.mutate("seed_active_live_task", (draft) => {
      draft.taskLines.push({
        id: taskLineId,
        threadId: group.threadId,
        title: "Running Task",
        status: "running",
        leadBotId: bot.id,
        cardMessageId: cardMsgId,
        steps: [],
        subagents: [],
        liveTaskCard: {
          taskLineId,
          mode: "solo",
          specEnabled: false,
          approvalRequired: false,
          phase: "running",
          leadBotId: bot.id,
          title: "Running Task",
          startedAt: now,
          updatedAt: now,
          steps: [],
        },
        updatedAt: now,
      });
      (draft.messagesByThread[group.threadId] ??= []).push({
        id: cardMsgId,
        threadId: group.threadId,
        role: "bot",
        senderBotId: bot.id,
        senderName: bot.name,
        kind: "task_card",
        text: "Running Task",
        liveTaskCard: {
          taskLineId,
          mode: "solo",
          specEnabled: false,
          approvalRequired: false,
          phase: "running",
          leadBotId: bot.id,
          title: "Running Task",
          startedAt: now,
          updatedAt: now,
          steps: [],
        },
        createdAt: now,
      });
    });

    // Unrelated plain message -> must NOT record mid-flight steering note
    postThreadMessage(srv.store, group.threadId, { text: "顺便聊个别的无关话题" });
    const tlAfterUnrelated = srv.store.getSnapshot().taskLines.find((t) => t.id === taskLineId);
    expect(tlAfterUnrelated?.liveTaskCard?.steps?.length ?? 0).toBe(0);

    // Explicit replyToId matching cardMessageId -> MUST record steering note
    postThreadMessage(srv.store, group.threadId, {
      text: "补充一下边界条件",
      replyToId: cardMsgId,
    });
    const tlAfterReply = srv.store.getSnapshot().taskLines.find((t) => t.id === taskLineId);
    expect(tlAfterReply?.liveTaskCard?.steps?.length).toBe(1);

    // Explicit @mention of leadBot -> MUST record steering note
    postThreadMessage(srv.store, group.threadId, {
      text: `@${bot.name} 再加一个测试`,
    });
    const tlAfterMention = srv.store.getSnapshot().taskLines.find((t) => t.id === taskLineId);
    expect(tlAfterMention?.liveTaskCard?.steps?.length).toBe(2);

    // Explicit steerTaskLineId -> MUST record steering note
    postThreadMessage(srv.store, group.threadId, {
      text: "追加一个子任务",
      steerTaskLineId: taskLineId,
    });
    const tlAfterSteerFlag = srv.store.getSnapshot().taskLines.find((t) => t.id === taskLineId);
    expect(tlAfterSteerFlag?.liveTaskCard?.steps?.length).toBe(3);
  });

  it("4. Workflow agent node falls back to run.initiatorBotId / net.initiatorBotId before group default bot", async () => {
    const tmpDir = makeTempDir("3pace-wf-initiator-");
    const srv = await startThreePaceServer({ port: 0, dataDir: tmpDir });
    runningServers.push(srv);

    const { bot2: secondBot, group } = await seedBotsAndGroup(srv);

    const executedBotIds: Array<string | null | undefined> = [];
    const res = await startEphemeralWorkflowNetRun(
      srv.store,
      {
        name: "Initiator Fallback Test",
        threadId: group.threadId,
        createdBy: "bot",
        initiatorBotId: secondBot.id,
        nodes: [
          {
            id: "n_agent",
            type: "agent",
            label: "Run Step",
            x: 200,
            y: 120,
            config: {
              instruction: "Do work",
            },
          },
        ],
      },
      {
        threadId: group.threadId,
        dryRun: false,
        executeAgentNode: async (ctx) => {
          executedBotIds.push(ctx.botId);
          return { output: "done", botName: ctx.botName ?? undefined };
        },
      },
    );

    expect(res.ok).toBe(true);
    expect(res.run?.initiatorBotId).toBe(secondBot.id);
    expect(executedBotIds).toEqual([secondBot.id]);
  });

  it("5. Discussion mode stamps needsStartApproval=true and triggeredByUserId on bot replies", async () => {
    const tmpDir = makeTempDir("3pace-start-approval-");
    const srv = await startThreePaceServer({ port: 0, dataDir: tmpDir });
    runningServers.push(srv);

    const { group } = await seedBotsAndGroup(srv);
    const snap = srv.store.getSnapshot();
    const posted = postThreadMessage(srv.store, group.threadId, {
      text: "先讨论一下架构方案",
      discussion: { enabled: true, style: "free" },
    });

    expect(posted.botMessages.length).toBeGreaterThan(0);
    expect(posted.botMessages[0]?.needsStartApproval).toBe(true);
    expect(posted.botMessages[0]?.triggeredByUserId).toBe(snap.me.id);
  });

  it("6. Script Routine defaults to inbox_only on failure (no group chat spam), and only wakes chat when notifyMode=chat_and_wake", async () => {
    const tmpDir = makeTempDir("3pace-srtn-inbox-");
    const srv = await startThreePaceServer({ port: 0, dataDir: tmpDir });
    runningServers.push(srv);

    const { bot1: bot, group } = await seedBotsAndGroup(srv);

    const created = createScriptRoutine(srv.store, {
      name: "Disk Watch",
      schedule: "*/5 * * * *",
      command: "echo 'disk-critical-98' && exit 1",
      onFailureWakeBotId: bot.id,
      onFailureThreadId: group.threadId,
    });
    expect(created.ok).toBe(true);
    expect(created.routine?.notifyMode).toBe("inbox_only");

    const msgsBefore = (srv.store.getSnapshot().messagesByThread[group.threadId] ?? []).length;
    const inboxBefore = (srv.store.getSnapshot().inbox ?? []).length;

    const runInbox = await runScriptRoutine(srv.store, created.routine!.id);
    expect(runInbox.ok).toBe(true);
    expect(runInbox.exitCode).toBe(1);
    expect(runInbox.wokeBot).toBe(false);
    expect(runInbox.alertMessage).toBeNull();
    expect(runInbox.inboxItem?.kind).toBe("script_routine_alert");
    expect(runInbox.inboxItem?.title).toContain("Disk Watch");
    expect(runInbox.inboxItem?.metadata?.exitCode).toBe(1);
    expect((srv.store.getSnapshot().messagesByThread[group.threadId] ?? []).length).toBe(msgsBefore);
    expect((srv.store.getSnapshot().inbox ?? []).length).toBe(inboxBefore + 1);

    // Switch to chat_and_wake -> posts to chat & wakes bot
    patchScriptRoutine(srv.store, created.routine!.id, { notifyMode: "chat_and_wake" });
    const runChat = await runScriptRoutine(srv.store, created.routine!.id);
    expect(runChat.wokeBot).toBe(true);
    expect(runChat.alertMessage?.text).toContain("disk-critical-98");
    expect((srv.store.getSnapshot().messagesByThread[group.threadId] ?? []).length).toBe(msgsBefore + 1);
  });

  it("7. MiniApp accessPolicy enforces readonly_locked and automation_only in HTTP proxy", async () => {
    const upstream = http.createServer((req, res) => {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true, method: req.method, path: req.url }));
    });
    extraHttpServers.push(upstream);
    await new Promise<void>((resolve) => upstream.listen(0, "127.0.0.1", () => resolve()));
    const upstreamAddr = upstream.address() as { port: number };

    const tmpDir = makeTempDir("3pace-miniapp-policy-");
    const srv = await startThreePaceServer({ port: 0, dataDir: tmpDir });
    runningServers.push(srv);

    const createRes = await fetch(`${srv.baseUrl}/api/mini-apps`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Locked Admin",
        kind: "url",
        url: `http://127.0.0.1:${upstreamAddr.port}/`,
        accessPolicy: "readonly_locked",
      }),
    });
    const createdJson = (await createRes.json()) as { ok: boolean; miniApp: { id: string; accessPolicy?: string } };
    expect(createdJson.ok).toBe(true);
    expect(createdJson.miniApp.accessPolicy).toBe("readonly_locked");
    const appId = createdJson.miniApp.id;

    // readonly_locked: GET succeeds, POST is 403
    const getReadonly = await fetch(`${srv.baseUrl}/api/mini-apps/${appId}/proxy/status`);
    expect(getReadonly.status).toBe(200);

    const postReadonly = await fetch(`${srv.baseUrl}/api/mini-apps/${appId}/proxy/mutate`, {
      method: "POST",
      body: JSON.stringify({ a: 1 }),
    });
    expect(postReadonly.status).toBe(403);
    const postErr = (await postReadonly.json()) as { error: string };
    expect(postErr.error).toBe("MiniApp is locked to read-only mode");

    // PATCH to automation_only
    const patchRes = await fetch(`${srv.baseUrl}/api/mini-apps/${appId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ accessPolicy: "automation_only" }),
    });
    expect(patchRes.status).toBe(200);

    // automation_only: GET without header -> 403; POST with header -> 403; GET with x-3pace-automation: 1 -> 200
    const browserGet = await fetch(`${srv.baseUrl}/api/mini-apps/${appId}/proxy/status`);
    expect(browserGet.status).toBe(403);

    const autoPost = await fetch(`${srv.baseUrl}/api/mini-apps/${appId}/proxy/mutate`, {
      method: "POST",
      headers: { "x-3pace-automation": "1" },
      body: JSON.stringify({ a: 1 }),
    });
    expect(autoPost.status).toBe(403);

    const autoGet = await fetch(`${srv.baseUrl}/api/mini-apps/${appId}/proxy/status`, {
      headers: { "x-3pace-automation": "1" },
    });
    expect(autoGet.status).toBe(200);
  });

  it("8. Group muted skips non-mention notifications and allows explicit @me mentions", async () => {
    const tmpDir = makeTempDir("3pace-group-mute-");
    const srv = await startThreePaceServer({ port: 0, dataDir: tmpDir });
    runningServers.push(srv);

    const { group } = await seedBotsAndGroup(srv);
    const patchRes = await fetch(`${srv.baseUrl}/api/groups/${group.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ muted: true }),
    });
    expect(patchRes.status).toBe(200);
    const snap = srv.store.getSnapshot();
    expect(snap.groups.find((g) => g.id === group.id)?.muted).toBe(true);

    expect(shouldSkipMutedGroupNotification(snap, group.threadId, "普通群消息", "message")).toBe(true);
    expect(shouldSkipMutedGroupNotification(snap, group.threadId, "@me 紧急审批", "mention")).toBe(false);
    expect(shouldSkipMutedGroupNotification(snap, group.threadId, "@me 请看一下", "message")).toBe(false);
  });

  it("9. Celine Watchlist persistence/dedupe + Brand Email Signatures preserve email_send_confirm", async () => {
    const tmpDir = makeTempDir("3pace-celine-");
    const srv = await startThreePaceServer({ port: 0, dataDir: tmpDir });
    runningServers.push(srv);

    const { bot1 } = await seedBotsAndGroup(srv);

    // Watchlist direct + tool invocation
    const up1 = upsertCelineWatchlistItem(tmpDir, {
      key: "news:btc-etf-2026",
      category: "news_dedupe",
      title: "BTC ETF inflow report",
      status: "open",
    });
    expect(up1.created).toBe(true);
    expect(hasCelineWatchlistKey(tmpDir, "news:btc-etf-2026")).toBe(true);

    const up2 = invokeRegisteredTool(srv.store, {
      tool: "celine_watchlist_upsert",
      botId: bot1.id,
      args: {
        key: "news:btc-etf-2026",
        category: "news_dedupe",
        title: "BTC ETF inflow report (updated)",
        status: "done",
      },
    });
    expect(up2.ok).toBe(true);
    const items = loadCelineWatchlist(tmpDir, { category: "news_dedupe" });
    expect(items.length).toBe(1);
    expect(items[0]?.status).toBe("done");

    const readTool = invokeRegisteredTool(srv.store, {
      tool: "celine_watchlist_read",
      botId: bot1.id,
      args: { category: "news_dedupe" },
    });
    expect(readTool.ok).toBe(true);
    expect((readTool.data as { count: number }).count).toBe(1);

    // Brand email signatures
    expect(resolveBrandEmailSignature("service@bit2go.io")).toContain("Bit2go Fintech Limited");
    expect(resolveBrandEmailSignature("decbankofficialservice@gmail.com")).toContain("DecBank Team");
    expect(appendBrandEmailSignature("Hello client,", "service@bit2go.io")).toContain("Bit2Go Team");

    // Preserves strict two-step email_send_confirm card
    const cardRes = createEmailSendConfirmCard(srv.store, {
      to: "client@example.com",
      from: "service@bit2go.io",
      subject: "Account Inquiry",
      body: "Thank you for contacting us.",
    });
    expect(cardRes.ok).toBe(true);
    if (cardRes.ok) {
      expect(cardRes.card.kind).toBe("email_send_confirm");
      expect(cardRes.card.status).toBe("pending");
      expect(cardRes.card.emailDraft?.body).toContain("Bit2Go Team");
      expect(cardRes.card.emailDraft?.body).toContain("Bit2go Fintech Limited");
    }
  });

  it("10. Parallel workflow attributes msg_wfcard_ & node outputs to initiatorBotId and folds completion summary into Hot Bubble without duplicate text spam", async () => {
    const tmpDir = makeTempDir("3pace-wf-parallel-attr-");
    const srv = await startThreePaceServer({ port: 0, dataDir: tmpDir });
    runningServers.push(srv);

    // group.memberBotIds is [bot1 (Simon), bot2 (Mingo)] — initiator is bot2 (Mingo), NOT first group member
    const { bot1, bot2, group } = await seedBotsAndGroup(srv);
    const msgsBefore = (srv.store.getSnapshot().messagesByThread[group.threadId] ?? []).length;

    const res = await startEphemeralWorkflowNetRun(
      srv.store,
      {
        name: "并行归属与热气泡聚合测试",
        threadId: group.threadId,
        createdBy: "bot",
        initiatorBotId: bot2.id,
        nodes: [
          {
            id: "n_parallel",
            type: "parallel",
            label: "并行调研",
            x: 240,
            y: 120,
            config: {
              blockKind: "dispatch",
              branches: [
                { id: "br_a", label: "分支 A", access: "read", instruction: "调研 A" },
                { id: "br_b", label: "分支 B", access: "read", instruction: "调研 B" },
              ],
            },
          },
        ],
      },
      {
        threadId: group.threadId,
        initiatorBotId: bot2.id,
        dryRun: false,
        executeAgentNode: async (ctx) => ({
          output: `完成 ${ctx.branch?.label ?? ctx.node.label}`,
          botName: ctx.botName ?? undefined,
        }),
      },
    );

    expect(res.ok).toBe(true);
    expect(res.run?.status).toBe("completed");
    const runId = res.run!.id;

    // Parallel node records __botId / __botName for downstream UI & task cards
    expect(res.run?.outputs?.["__botId:n_parallel"]).toBe(bot2.id);
    expect(res.run?.outputs?.["__botName:n_parallel"]).toBe(bot2.name);

    const msgs = srv.store.getSnapshot().messagesByThread[group.threadId] ?? [];
    // Only the single unified task_card bubble was added — NO separate duplicate text summary bubble
    expect(msgs.length).toBe(msgsBefore + 1);

    const cardMsg = msgs.find((m) => m.id === `msg_wfcard_${runId}`);
    expect(cardMsg).toBeDefined();
    expect(cardMsg!.kind).toBe("task_card");
    // Attributed to initiator (bot2 / Mingo), NOT group's first member (bot1 / Simon)
    expect(cardMsg!.senderBotId).toBe(bot2.id);
    expect(cardMsg!.senderBotId).not.toBe(bot1.id);
    expect(cardMsg!.senderName).toBe(bot2.name);
    expect(cardMsg!.liveTaskCard?.leadBotId).toBe(bot2.id);
    expect(cardMsg!.liveTaskCard?.phase).toBe("completed");
    // Completion summary is folded into the unified task card
    expect(cardMsg!.text).toContain("工作流「并行归属与热气泡聚合测试」已全部完成");
    expect(cardMsg!.text).toContain("并行调研");

    // No separate standalone completion text bubble
    const duplicateTextSummaries = msgs.filter(
      (m) => m.kind === "text" && m.text.includes("已全部完成"),
    );
    expect(duplicateTextSummaries).toHaveLength(0);
  });
});
