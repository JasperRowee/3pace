import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import type { Bot, DocItem, Friend, Group, Message, Project } from "@3pace/shared";
import { afterEach, describe, expect, it } from "vitest";
import { buildSplitPromptContext } from "../ai/runner.ts";
import { extractTokenUsageFromRecord, parseCliEvent } from "../ai/stream-exec.ts";
import {
  detectExplicitWorkflowDirective,
  pickMessageForBot,
  registerP2pMessagePusher,
  registerP2pWakeupPusher,
  type P2pRemoteWakeupPayload,
} from "../chat-engine.ts";
import { ThreePaceStore } from "../db.ts";
import { startThreePaceServer, type RunningThreePaceServer } from "../index.ts";
import { P2pSyncCoordinator } from "../p2p/sync.ts";
import { buildWorkflowNodeSystemContext } from "../routes-ext.ts";
import {
  listWorkflowNets,
  startEphemeralWorkflowNetRun,
  truncateCleanMarkdown,
} from "../runtime/workflow-net.ts";

const tempDirs: string[] = [];
const runningServers: RunningThreePaceServer[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function httpJson(
  baseUrl: string,
  pathname: string,
  opts?: { method?: string; body?: unknown },
): Promise<{ status: number; body: Record<string, unknown> }> {
  return new Promise((resolve, reject) => {
    const url = new URL(pathname, baseUrl);
    const payload = opts?.body !== undefined ? JSON.stringify(opts.body) : undefined;
    const req = http.request(
      {
        hostname: url.hostname,
        port: url.port,
        path: `${url.pathname}${url.search}`,
        method: opts?.method ?? "GET",
        headers: payload
          ? { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(payload) }
          : undefined,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("end", () => {
          const raw = Buffer.concat(chunks).toString("utf8");
          try {
            resolve({ status: res.statusCode ?? 0, body: JSON.parse(raw) as Record<string, unknown> });
          } catch {
            resolve({ status: res.statusCode ?? 0, body: { raw } });
          }
        });
      },
    );
    req.on("error", reject);
    if (payload) req.write(payload);
    req.end();
  });
}

afterEach(async () => {
  while (runningServers.length > 0) {
    const srv = runningServers.pop()!;
    await srv.close();
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("v0.4.5 P2P streaming bubble, ephemeral workflow task card, remote wakeup & thinking modules", () => {
  it("1. handleIncomingBotTurnStatus sets isRemoteFriend: false + streaming: true and clears streaming: false on idle", () => {
    process.env.THREE_PACE_TEST_MODE = "1";
    process.env.THREE_PACE_DEMO_SEED = "0";
    const store = new ThreePaceStore(makeTempDir("3pace-v045-stream-"));
    const sync = new P2pSyncCoordinator(store);
    const peerNodeId = "iroh://peer-stream-bot-001";
    const groupId = "grp_v045_stream";
    const threadId = "thr_v045_stream";
    const remoteBotId = "bot_remote_stream_1";
    const now = Date.now();

    store.mutate("seed_stream_fixture", (snap) => {
      snap.me.irohNodeId = "iroh://local-me-v045";
      const friend: Friend = {
        id: "fr_stream_1",
        name: "Alice",
        irohNodeId: peerNodeId,
        status: "online",
        note: "",
        dmThreadId: "thr_dm_alice",
        addedAt: now,
      };
      snap.friends.push(friend);

      const remoteBot: Bot = {
        id: remoteBotId,
        name: "Taffy",
        title: "Remote Bot",
        ownerId: friend.id,
        ownerName: friend.name,
        ownerDeviceName: "Alice Mac",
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
          allowShellExecution: false,
          allowMiniAppWrite: false,
          allowBrowserControl: false,
          exposeOwnerPrivateMemoryInGroups: false,
        },
        skillIds: [],
        busy: false,
        turnPhase: "idle",
        currentActivity: null,
        dmThreadId: "thr_dm_remote_taffy_v045",
        createdAt: now,
      };
      snap.bots.push(remoteBot);

      const group: Group = {
        id: groupId,
        name: "Stream Team",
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
        unreadCount: 0,
        pinned: false,
        hidden: false,
        lastMessagePreview: "",
        lastMessageAt: now,
      });
      snap.messagesByThread[threadId] = [];
    });

    const msgId = "msg_remote_taffy_stream_1";
    // First streaming chunk
    const r1 = sync.handleIncomingBotTurnStatus({
      fromNodeId: peerNodeId,
      threadId,
      groupId,
      botId: "bot_origin_taffy",
      botName: "Taffy",
      turnPhase: "thinking",
      currentActivity: "思考中",
      busy: true,
      messageId: msgId,
      partialText: "正在生成方案...",
      at: now + 10,
    });
    expect(r1.ok).toBe(true);
    expect(r1.upsertedMessageId).toBe(msgId);

    const msg1 = (store.getSnapshot().messagesByThread[threadId] ?? []).find(
      (m) => m.id === msgId,
    ) as (Message & { streaming?: boolean }) | undefined;
    expect(msg1).toBeDefined();
    expect(msg1!.role).toBe("bot");
    expect(msg1!.senderBotId).toBe(remoteBotId);
    expect(msg1!.isRemoteFriend).toBe(false);
    expect(msg1!.streaming).toBe(true);

    // Second streaming chunk updates existing message and keeps streaming: true + isRemoteFriend: false
    const r2 = sync.handleIncomingBotTurnStatus({
      fromNodeId: peerNodeId,
      threadId,
      groupId,
      botId: "bot_origin_taffy",
      botName: "Taffy",
      turnPhase: "editing",
      currentActivity: "正在动手中",
      busy: true,
      messageId: msgId,
      partialText: "正在生成方案...\n已补充架构图。",
      at: now + 20,
    });
    expect(r2.ok).toBe(true);
    const msg2 = (store.getSnapshot().messagesByThread[threadId] ?? []).find(
      (m) => m.id === msgId,
    ) as (Message & { streaming?: boolean }) | undefined;
    expect(msg2!.isRemoteFriend).toBe(false);
    expect(msg2!.streaming).toBe(true);
    expect(msg2!.text).toContain("已补充架构图");

    // Idle event without partialText clears streaming = false on existing message
    const r3 = sync.handleIncomingBotTurnStatus({
      fromNodeId: peerNodeId,
      threadId,
      groupId,
      botId: "bot_origin_taffy",
      botName: "Taffy",
      turnPhase: "idle",
      busy: false,
      messageId: msgId,
      at: now + 30,
    });
    expect(r3.ok).toBe(true);
    expect(r3.upsertedMessageId).toBe(msgId);
    const msg3 = (store.getSnapshot().messagesByThread[threadId] ?? []).find(
      (m) => m.id === msgId,
    ) as (Message & { streaming?: boolean }) | undefined;
    expect(msg3!.streaming).toBe(false);
    expect(msg3!.isRemoteFriend).toBe(false);

    // Completed envelope merge into existing message ensures isRemoteFriend: false and streaming: false
    const envRes = sync.handleIncomingEnvelope({
      fromNodeId: peerNodeId,
      fromName: "Alice",
      groupId,
      threadId,
      message: {
        id: msgId,
        threadId,
        role: "bot",
        kind: "text",
        senderBotId: remoteBotId,
        senderName: "Taffy",
        text: "正在生成方案...\n已补充架构图。\n最终完整回复已就绪。",
        createdAt: now + 10,
      },
    });
    expect(envRes.ok).toBe(true);
    const msgFinal = (store.getSnapshot().messagesByThread[threadId] ?? []).find(
      (m) => m.id === msgId,
    ) as (Message & { streaming?: boolean }) | undefined;
    expect(msgFinal!.isRemoteFriend).toBe(false);
    expect(msgFinal!.streaming).toBe(false);
    expect(msgFinal!.text).toContain("最终完整回复已就绪");

    sync.stopBackgroundPullSync();
  });

  it("2. Ephemeral workflow run (POST /api/workflow-nets/run-ephemeral) does NOT pollute snap.workflowNets, creates LiveTaskCard, rich taskLine.steps & role:bot summary", async () => {
    process.env.THREE_PACE_TEST_MODE = "1";
    process.env.THREE_PACE_DEMO_SEED = "0";
    const srv = await startThreePaceServer({ port: 0, dataDir: makeTempDir("3pace-v045-wfeph-") });
    runningServers.push(srv);

    const beforeNets = listWorkflowNets(srv.store);
    // Clean 8 built-in presets (no duplicate tpl_blind_2way_design_direct)
    expect(beforeNets.filter((n) => n.builtIn)).toHaveLength(8);
    expect(beforeNets.some((n) => n.id === "tpl_blind_2way_design_direct")).toBe(false);
    // v0.5.0 replaced the old presets (incl. tpl_interview_then_execute) with 8 curated workflows;
    // the curated blind preset carries the structural block schema (dispatch → gate → direct execute).
    const blindTpl = beforeNets.find((n) => n.id === "tpl_blind_design_direct")!;
    expect(blindTpl).toBeDefined();
    expect(blindTpl.nodes.find((n) => n.id === "n_blind")?.config.blockKind).toBe("dispatch");
    expect(blindTpl.nodes.find((n) => n.id === "n_blind")?.config.dispatchCategory).toBe("blind");
    expect(blindTpl.nodes.find((n) => n.id === "n_gate")?.type).toBe("gate");
    expect(blindTpl.nodes.find((n) => n.id === "n_execute")?.config.blockKind).toBe("execute");
    expect(blindTpl.nodes.find((n) => n.id === "n_execute")?.config.executeMode).toBe("direct");

    // Ensure a local bot + DM thread exist when demo seed is off
    let threadId = srv.store.getSnapshot().threads[0]?.id ?? "";
    if (!threadId) {
      const botRes = await httpJson(srv.baseUrl, "/api/bots", {
        method: "POST",
        body: { name: "EphBot", engine: "claude", model: "claude-sonnet-4-6" },
      });
      const createdBot = botRes.body.bot as { dmThreadId: string };
      threadId = createdBot.dmThreadId;
    }

    const res = await httpJson(srv.baseUrl, "/api/workflow-nets/run-ephemeral", {
      method: "POST",
      body: {
        name: "临时两路盲选测试",
        threadId,
        triggerInput: "对比两个缓存方案",
        dryRun: false,
        async: false,
        nodes: [
          {
            id: "n_dispatch",
            type: "parallel",
            label: "两路盲选",
            x: 300,
            y: 140,
            config: {
              blockKind: "dispatch",
              dispatchCategory: "blind",
              blindMode: true,
              branches: [
                { id: "b_a", label: "方案 A · Redis", access: "read", instruction: "分析 Redis 缓存方案与过期策略" },
                { id: "b_b", label: "方案 B · SQLite WAL", access: "read", instruction: "分析本地 SQLite WAL 缓存方案" },
              ],
            },
          },
          {
            id: "n_judge",
            type: "agent",
            label: "盲审裁决",
            x: 560,
            y: 140,
            config: {
              blockKind: "converge",
              convergeMode: "blind_judge",
              access: "read",
              instruction: "汇总对比并给出结论：\n{{n_dispatch.output}}",
            },
          },
        ],
      },
    });
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
    expect(String(res.body.netId)).toMatch(/^wfeph_/);
    const runObj = res.body.run as { id: string; status: string };
    expect(runObj.status).toBe("completed");

    // Ephemeral run MUST NOT pollute saved workflowNets
    const afterNets = listWorkflowNets(srv.store);
    expect(afterNets.length).toBe(beforeNets.length);
    expect(afterNets.some((n) => n.id === res.body.netId)).toBe(false);

    const snap = srv.store.getSnapshot();
    // 1) TaskLine has expanded parallel branches with detail & botName + liveTaskCard
    const tl = snap.taskLines.find((t) => t.id === `tl_wf_${runObj.id}`);
    expect(tl).toBeDefined();
    expect(tl!.status).toBe("done");
    expect(tl!.steps.length).toBe(3); // 2 expanded branches + n_judge
    const richSteps = tl!.steps as Array<{ id: string; title: string; detail?: string; botName?: string }>;
    expect(richSteps[0]!.title).toContain("方案 A · Redis");
    expect(richSteps[0]!.detail).toBeTruthy();
    expect(richSteps[0]!.botName).toBeTruthy();
    expect(richSteps[1]!.title).toContain("方案 B · SQLite WAL");
    expect(tl!.liveTaskCard?.mode).toBe("blind");
    expect(tl!.liveTaskCard?.phase).toBe("completed");
    expect(tl!.liveTaskCard?.workers?.length).toBe(2);

    // 2) Chat thread has transparent kind:"task_card" message (upserted by msg_wfcard_<runId>)
    const msgs = snap.messagesByThread[threadId] ?? [];
    const cardMsg = msgs.find((m) => m.id === `msg_wfcard_${runObj.id}`);
    expect(cardMsg).toBeDefined();
    expect(cardMsg!.kind).toBe("task_card");
    expect(cardMsg!.liveTaskCard?.taskLineId).toBe(`tl_wf_${runObj.id}`);
    expect(cardMsg!.liveTaskCard?.phase).toBe("completed");

    // 3) Completion summary is folded into the role:"bot" task card (Unified Hot Bubble invariant, AGENTS.md §2)
    //    — NOT role:"system", no duplicate standalone text bubble, no raw ✅ emoji
    expect(msgs.filter((m) => m.kind === "text" && m.text.includes("已全部完成"))).toHaveLength(0);
    const summaryMsg = cardMsg!;
    expect(summaryMsg.text).toContain("工作流「临时两路盲选测试」已全部完成");
    expect(summaryMsg.role).toBe("bot");
    expect(summaryMsg.senderBotId).toBeTruthy();
    expect(summaryMsg.text).not.toContain("✅");

    // Bonus: verify truncateCleanMarkdown never splits Markdown links mid-URL
    const mdSample = "第一句完成。详见 [完整规范文档](https://example.com/very-long-design-spec-path/v045) 与补充说明。";
    const truncated = truncateCleanMarkdown(mdSample, 35);
    expect(truncated).not.toMatch(/\[[^\]]+\]\([^)]*$/);

    // Bonus: verify direct startEphemeralWorkflowNetRun works cleanly
    const directRes = await startEphemeralWorkflowNetRun(
      srv.store,
      {
        name: "直接调用临时流",
        nodes: [{ id: "n_step", type: "agent", label: "调研", x: 300, y: 140, config: { access: "read", instruction: "调研要点" } }],
        threadId,
      },
      { dryRun: true },
    );
    expect(directRes.ok).toBe(true);
    expect(listWorkflowNets(srv.store).length).toBe(beforeNets.length);
  });

  it("3. pickMessageForBot for a remote friend Bot pushes a silent P2P wakeup quoting messageId (no visible wakeup message)", () => {
    process.env.THREE_PACE_TEST_MODE = "1";
    process.env.THREE_PACE_DEMO_SEED = "0";
    const store = new ThreePaceStore(makeTempDir("3pace-v045-wakeup-"));
    const now = Date.now();
    const threadId = "thr_v045_wakeup";
    const remoteBotId = "bot_remote_wakeup_1";
    const targetMsgId = "msg_target_quote_1";

    store.mutate("seed_wakeup_fixture", (snap) => {
      const remoteBot: Bot = {
        id: remoteBotId,
        name: "TaffyRemote",
        title: "Remote Bot",
        ownerId: "fr_peer_1",
        ownerName: "Teammate",
        ownerDeviceName: "Teammate Mac",
        ownerNodeId: "iroh://peer-wakeup-001",
        isRemoteFriendBot: true,
        engine: "claude",
        model: "claude-sonnet-4-6",
        memoryGeneral: "",
        memoryOwnerPrivate: "",
        systemPrompt: "Remote bot.",
        callPolicy: {
          allowedCallers: [snap.me.id, "fr_peer_1"],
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
        dmThreadId: "thr_dm_taffy_wakeup",
        createdAt: now,
      };
      snap.bots.push(remoteBot);
      snap.groups.push({
        id: "grp_wakeup_1",
        name: "Wakeup Group",
        threadId,
        memberBotIds: [snap.bots[0]!.id, remoteBotId],
        memberFriendIds: ["fr_peer_1"],
        defaultResponder: { kind: "auto" },
        createdAt: now,
      });
      snap.threads.push({
        id: threadId,
        kind: "group",
        targetId: "grp_wakeup_1",
        title: "Wakeup Group",
        unreadCount: 0,
        pinned: false,
        hidden: false,
        lastMessagePreview: "",
        lastMessageAt: now,
      });
      snap.messagesByThread[threadId] = [
        {
          id: targetMsgId,
          threadId,
          role: "user",
          kind: "text",
          senderUserId: snap.me.id,
          senderName: snap.me.name,
          text: "请帮我检查一下接口性能",
          createdAt: now,
        },
      ];
    });

    const pushed: Array<{ threadId: string; msg: Message }> = [];
    registerP2pMessagePusher(store, async (tid, msg) => {
      pushed.push({ threadId: tid, msg });
    });
    // v0.5.0 Silent Remote Wakeup: picking a remote friend Bot no longer inserts a visible
    // `@Bot 请处理上面这条消息` user message; it pushes a silent wakeup payload quoting messageId.
    const pushedWakeups: P2pRemoteWakeupPayload[] = [];
    registerP2pWakeupPusher(store, async (payload) => {
      pushedWakeups.push(payload);
    });
    const msgCountBefore = (store.getSnapshot().messagesByThread[threadId] ?? []).length;

    const res = pickMessageForBot(store, threadId, targetMsgId, remoteBotId);
    expect(res.ok).toBe(true);
    expect((res as { silentRemoteWakeup?: boolean }).silentRemoteWakeup).toBe(true);

    // No visible wakeup user message appended, and no P2P chat message pushed
    const threadMsgs = store.getSnapshot().messagesByThread[threadId] ?? [];
    expect(threadMsgs.length).toBe(msgCountBefore);
    expect(threadMsgs.some((m) => m.text.includes("请处理上面这条消息"))).toBe(false);
    expect(pushed.length).toBe(0);

    // Silent wakeup pushed via P2P quoting the target messageId
    expect(pushedWakeups.length).toBe(1);
    expect(pushedWakeups[0]).toMatchObject({
      threadId,
      groupId: "grp_wakeup_1",
      messageId: targetMsgId,
      botId: remoteBotId,
      botName: "TaffyRemote",
      requestedBy: store.getSnapshot().me.id,
      targetOwnerNodeId: "iroh://peer-wakeup-001",
    });
  });

  it("4. buildSplitPromptContext injects thinking modules in isReadOnlyDiscussion mode, keeps deterministic order <=6, and stream-exec parses token/cache usage", () => {
    process.env.THREE_PACE_TEST_MODE = "1";
    process.env.THREE_PACE_DEMO_SEED = "0";
    const store = new ThreePaceStore(makeTempDir("3pace-v045-thinking-"));
    const now = Date.now();
    const threadId = "thr_v045_discuss";
    const groupId = "grp_v045_discuss";
    const projectId = "proj_v045_discuss";

    store.mutate("seed_discuss_thinking_fixture", (snap) => {
      if (snap.bots.length === 0) {
        snap.bots.push({
          id: "bot_v045_local_1",
          name: "LocalArchitect",
          title: "Architect",
          ownerId: snap.me.id,
          ownerName: snap.me.name,
          ownerDeviceName: "My Mac",
          engine: "claude",
          model: "claude-sonnet-4-6",
          memoryGeneral: "",
          memoryOwnerPrivate: "",
          systemPrompt: "You are LocalArchitect.",
          callPolicy: {
            allowedCallers: [snap.me.id],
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
          dmThreadId: "thr_dm_v045_local_1",
          createdAt: now,
        });
      }
      snap.activeThinkingPresetId = "preset_compact_5";
      snap.thinkingPresets = [
        ...(snap.thinkingPresets ?? []),
        {
          id: "preset_compact_5",
          name: "精简五槽位",
          description: "5 槽位稳定缓存前缀测试",
          slotSkillMap: {
            架构规划: "sk_sp_planning",
            "UI 与设计": "sk_builtin_ui_design",
            代码审查: "sk_sp_code_review",
            排查调试: "sk_sp_debugging",
            前端实现: "sk_builtin_frontend",
          },
          updatedAt: now,
        },
      ];
      // Ensure those skills are installed
      for (const sk of snap.skills ?? []) {
        if (
          [
            "sk_sp_planning",
            "sk_builtin_ui_design",
            "sk_sp_code_review",
            "sk_sp_debugging",
            "sk_builtin_frontend",
          ].includes(sk.id)
        ) {
          sk.installed = true;
        }
      }
      const project: Project = {
        id: projectId,
        name: "3pace Core",
        description: "Core project",
        sharedMarkdown: "遵循 TypeScript 严格模式",
        normDocs: [],
        botIds: [snap.bots[0]!.id],
        memberBotIds: [snap.bots[0]!.id],
        memberFriendIds: [],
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
      const specDoc: DocItem = {
        id: "doc_design_spec_v045",
        title: "DESIGN.md — 团队视觉设计规范",
        kind: "doc",
        projectId,
        ownerId: snap.me.id,
        ownerName: snap.me.name,
        visibility: "shared",
        grants: [],
        content: "主色采用 #2563EB，圆角统一 12px。",
        createdBy: "person",
        createdAt: now,
        updatedAt: now,
      };
      snap.docs.push(specDoc);

      snap.groups.push({
        id: groupId,
        name: "Discuss Room",
        projectId,
        threadId,
        memberBotIds: [snap.bots[0]!.id],
        memberFriendIds: [],
        defaultResponder: { kind: "auto" },
        workflowTopMode: "discuss",
        thinkingPresetId: "preset_compact_5",
        createdAt: now,
      });
      snap.threads.push({
        id: threadId,
        kind: "group",
        targetId: groupId,
        projectId,
        title: "Discuss Room",
        unreadCount: 0,
        pinned: false,
        hidden: false,
        lastMessagePreview: "",
        lastMessageAt: now,
      });
      snap.messagesByThread[threadId] = [];
    });

    const snap = store.getSnapshot();
    const bot = snap.bots[0]!;
    // In isReadOnlyDiscussion (workflowTopMode = "discuss"), thinking modules MUST still inject (read-safe slots)
    const ctxDiscuss = buildSplitPromptContext(snap, threadId, bot, true, null, store, undefined, "讨论一下架构设计与 UI 规范");
    expect(ctxDiscuss.systemPrompt).toContain("[Active Thinking Modules");
    expect(ctxDiscuss.systemPrompt).toContain("架构规划");
    expect(ctxDiscuss.systemPrompt).toContain("UI 与设计");
    // Write-only frontend slot is filtered out in read-only discussion mode
    expect(ctxDiscuss.systemPrompt).not.toContain("[前端实现]");

    // Deterministic order across different prompts when <= 6 slots in execute mode
    store.mutate("switch_to_execute", (s) => {
      const g = s.groups.find((gr) => gr.id === groupId);
      if (g) g.workflowTopMode = "execute";
    });
    const snapExec = store.getSnapshot();
    const ctxTurn1 = buildSplitPromptContext(snapExec, threadId, bot, true, null, store, undefined, "实现前端按钮样式");
    const ctxTurn2 = buildSplitPromptContext(snapExec, threadId, bot, true, null, store, undefined, "排查后端数据库超时");
    const extractThinkingBlock = (s: string) => {
      const start = s.indexOf("[Active Thinking Modules");
      const end = s.indexOf("\n\n[", start + 1);
      return start >= 0 ? s.slice(start, end > start ? end : undefined) : "";
    };
    expect(extractThinkingBlock(ctxTurn1.systemPrompt)).toBe(extractThinkingBlock(ctxTurn2.systemPrompt));
    expect(extractThinkingBlock(ctxTurn1.systemPrompt)).toContain("[前端实现]");

    // Workflow node systemContext also receives active thinking preset & project shared design specs
    const wfSysCtx = buildWorkflowNodeSystemContext(snapExec, threadId, bot, "测试工作流", "方案设计", "read");
    expect(wfSysCtx).toContain("[Active Thinking Modules");
    expect(wfSysCtx).toContain("[Project Shared Specs & Team Memory]");
    expect(wfSysCtx).toContain("主色采用 #2563EB");

    // Token & prompt cache usage parsing (Anthropic style + OpenAI style + CLI stream event)
    const claudeEvents = parseCliEvent(
      "claude",
      JSON.stringify({
        type: "result",
        result: "Done",
        usage: {
          input_tokens: 1000,
          output_tokens: 250,
          cache_read_input_tokens: 4000,
          cache_creation_input_tokens: 0,
        },
      }),
    );
    const claudeUsageEvt = claudeEvents.find((e) => e.kind === "usage");
    expect(claudeUsageEvt && claudeUsageEvt.kind === "usage" ? claudeUsageEvt.usage : null).toEqual({
      inputTokens: 1000,
      outputTokens: 250,
      cacheReadTokens: 4000,
      cacheCreationTokens: 0,
      cacheHitRatio: 0.8,
    });

    const openaiUsage = extractTokenUsageFromRecord({
      usage: {
        prompt_tokens: 2000,
        completion_tokens: 300,
        prompt_tokens_details: { cached_tokens: 1500 },
      },
    });
    expect(openaiUsage).toEqual({
      inputTokens: 2000,
      outputTokens: 300,
      cacheReadTokens: 1500,
      cacheCreationTokens: 0,
      cacheHitRatio: 0.75,
    });

    // NL workflow directive detection: triggers on unambiguous commands, NEVER on normal chat
    expect(detectExplicitWorkflowDirective("我们讨论一下设计")).toBeNull();
    expect(detectExplicitWorkflowDirective("先设计再实现好不好？")).toBeNull();
    const blindSpec = detectExplicitWorkflowDirective("按照两路盲选设计直出来做一下首页改版");
    expect(blindSpec).not.toBeNull();
    expect(blindSpec!.nodes.some((n) => n.config.dispatchCategory === "blind")).toBe(true);
    const tddSpec = detectExplicitWorkflowDirective("先设计再并行TDD实现支付回调");
    expect(tddSpec).not.toBeNull();
    expect(tddSpec!.nodes.some((n) => n.config.branchExecuteMode === "tdd")).toBe(true);
    const interviewSpec = detectExplicitWorkflowDirective("先采访再执行这个需求");
    expect(interviewSpec).not.toBeNull();
    expect(interviewSpec!.nodes.some((n) => n.config.blockKind === "interview" && n.config.requireApproval)).toBe(true);
  });
});
