import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Bot, Friend, Group, Message, Project, ServerEvent } from "@3pace/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { stripLegacyChorusWorkspaceRefs, ThreePaceStore } from "../db.ts";
import { P2pSyncCoordinator } from "../p2p/sync.ts";

describe("Remote hot-bubble sync & legacy Chorus ref cleanup", () => {
  let tmpDir: string;
  let store: ThreePaceStore;
  let sync: P2pSyncCoordinator;

  const peerNodeId = "iroh://peer-modric-owner-0001";
  const groupId = "grp_hot_bubble";
  const threadId = "thr_hot_bubble";
  const remoteBotId = "bot_remote_modric";

  beforeEach(() => {
    process.env.THREE_PACE_TEST_MODE = "1";
    process.env.THREE_PACE_DEMO_SEED = "0";
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "3pace-remote-hot-bubble-"));
    store = new ThreePaceStore(tmpDir);
    sync = new P2pSyncCoordinator(store);

    const now = Date.now();
    store.mutate("seed_hot_bubble_fixture", (snap) => {
      snap.me.irohNodeId = "iroh://local-me-0000";

      const friend: Friend = {
        id: "fr_peer_1",
        name: "Jasper",
        irohNodeId: peerNodeId,
        status: "online",
        note: "",
        dmThreadId: "thr_dm_jasper",
        addedAt: now,
      };
      snap.friends.push(friend);

      const remoteBot: Bot = {
        id: remoteBotId,
        name: "Modric",
        title: "Remote Engineer Bot",
        ownerId: friend.id,
        ownerName: friend.name,
        ownerDeviceName: "Jasper Mac",
        ownerNodeId: peerNodeId,
        isRemoteFriendBot: true,
        engine: "claude",
        model: "claude-sonnet-4-6",
        memoryGeneral: "",
        memoryOwnerPrivate: "",
        systemPrompt: "You are Modric.",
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
        dmThreadId: "thr_dm_remote_modric",
        createdAt: now,
      };
      snap.bots.push(remoteBot);

      const group: Group = {
        id: groupId,
        name: "Bit2Go Core",
        memberFriendIds: [friend.id],
        memberBotIds: [remoteBotId],
        defaultResponder: { kind: "auto" },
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
  });

  afterEach(() => {
    store.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("creates and updates remote bot streaming message with toolCalls + liveTaskCard.steps and emits SSE", () => {
    const emittedEvents: ServerEvent[] = [];
    const unsubscribe = store.subscribe((ev) => {
      emittedEvents.push(ev);
    });

    try {
      const startedAt = Date.now() - 12_000;
      const firstRes = sync.handleIncomingBotTurnStatus(
        {
          fromNodeId: peerNodeId,
          threadId,
          groupId,
          botId: remoteBotId,
          botName: "Modric",
          turnPhase: "reading",
          currentActivity: "草稿中 · read_file",
          busy: true,
          messageId: "msg_remote_live_1",
          startedAt,
          steps: [
            { id: "auto_phase_investigate", title: "排查与定位", status: "running", assigneeName: "Modric" },
          ],
          toolCalls: [
            { id: "tc_1", name: "read_file", summary: "packages/server/src/p2p/sync.ts", status: "running" },
          ],
          at: Date.now(),
        },
        peerNodeId,
      );

      expect(firstRes.ok).toBe(true);
      expect(firstRes.upsertedMessageId).toBe("msg_remote_live_1");

      const snap1 = store.getSnapshot();
      const liveMsg1 = (snap1.messagesByThread[threadId] ?? []).find(
        (m) => m.id === "msg_remote_live_1",
      ) as (Message & { streaming?: boolean; toolCalls?: Array<{ id: string; name: string; status: string }> }) | undefined;

      expect(liveMsg1).toBeDefined();
      expect(liveMsg1?.streaming).toBe(true);
      expect(liveMsg1?.senderBotId).toBe(remoteBotId);
      expect(liveMsg1?.toolCalls).toHaveLength(1);
      expect(liveMsg1?.toolCalls?.[0]?.name).toBe("read_file");
      expect(liveMsg1?.liveTaskCard?.mode).toBe("solo");
      expect(liveMsg1?.liveTaskCard?.phase).toBe("running");
      expect(liveMsg1?.liveTaskCard?.leadBotId).toBe(remoteBotId);
      expect(liveMsg1?.liveTaskCard?.startedAt).toBe(startedAt);
      expect(liveMsg1?.liveTaskCard?.toolCallCount).toBe(1);
      expect(liveMsg1?.liveTaskCard?.steps).toEqual([
        { id: "auto_phase_investigate", title: "排查与定位", status: "running" },
      ]);
      expect(
        emittedEvents.some(
          (ev) => ev.type === "message_created" && ev.message.id === "msg_remote_live_1",
        ),
      ).toBe(true);

      emittedEvents.length = 0;

      // Second update without messageId matches the latest streaming message from matchedBot.id
      const secondRes = sync.handleIncomingBotTurnStatus(
        {
          fromNodeId: peerNodeId,
          threadId,
          groupId,
          botId: remoteBotId,
          botName: "Modric",
          turnPhase: "editing",
          currentActivity: "草稿中 · edit_file",
          busy: true,
          partialText: "已定位问题，正在修复同步逻辑。",
          startedAt,
          steps: [
            { id: "auto_phase_investigate", title: "排查与定位", status: "done", assigneeName: "Modric" },
            { id: "auto_phase_implement", title: "修改与实现", status: "running", assigneeName: "Modric" },
          ],
          toolCalls: [
            { id: "tc_1", name: "read_file", summary: "packages/server/src/p2p/sync.ts", status: "done" },
            { id: "tc_2", name: "edit_file", summary: "packages/server/src/p2p/sync.ts", status: "running" },
          ],
          at: Date.now(),
        },
        peerNodeId,
      );

      expect(secondRes.ok).toBe(true);
      expect(secondRes.upsertedMessageId).toBe("msg_remote_live_1");

      const snap2 = store.getSnapshot();
      const liveMsg2 = (snap2.messagesByThread[threadId] ?? []).find(
        (m) => m.id === "msg_remote_live_1",
      ) as (Message & { streaming?: boolean; toolCalls?: Array<{ id: string; name: string; status: string }> }) | undefined;

      expect(liveMsg2?.text).toBe("已定位问题，正在修复同步逻辑。");
      expect(liveMsg2?.toolCalls).toHaveLength(2);
      expect(liveMsg2?.liveTaskCard?.steps).toEqual([
        { id: "auto_phase_investigate", title: "排查与定位", status: "done" },
        { id: "auto_phase_implement", title: "修改与实现", status: "running" },
      ]);
      expect(liveMsg2?.liveTaskCard?.toolCallCount).toBe(2);
      expect(
        emittedEvents.some(
          (ev) => ev.type === "message_created" && ev.message.id === "msg_remote_live_1",
        ),
      ).toBe(true);

      // Final idle update marks streaming=false and liveTaskCard.phase="completed"
      emittedEvents.length = 0;
      const idleRes = sync.handleIncomingBotTurnStatus(
        {
          fromNodeId: peerNodeId,
          threadId,
          groupId,
          botId: remoteBotId,
          botName: "Modric",
          turnPhase: "idle",
          busy: false,
          at: Date.now(),
        },
        peerNodeId,
      );

      expect(idleRes.ok).toBe(true);
      const snap3 = store.getSnapshot();
      const liveMsg3 = (snap3.messagesByThread[threadId] ?? []).find(
        (m) => m.id === "msg_remote_live_1",
      ) as (Message & { streaming?: boolean }) | undefined;

      expect(liveMsg3?.streaming).toBe(false);
      expect(liveMsg3?.liveTaskCard?.phase).toBe("completed");
      expect(
        emittedEvents.some(
          (ev) => ev.type === "message_created" && ev.message.id === "msg_remote_live_1",
        ),
      ).toBe(true);
    } finally {
      unsubscribe();
    }
  });

  it("strips legacy .harness3/workbench and .chorus-file.json lines from bot memory and project normDocs while preserving normal content", () => {
    const now = Date.now();
    store.mutate("seed_legacy_chorus_refs", (snap) => {
      const bot = snap.bots[0]!;
      bot.memoryGeneral = [
        "# 通用规范",
        "所有文档优先使用 3pace Docs 工具保存。",
        "",
        "旧工作区路径：/Users/sen/.harness3/workbench/bit2go/notes.md",
        "元数据文件：.chorus-file.json",
        "",
        "",
        "代码提交前必须执行 typecheck 和单测。",
      ].join("\n");
      (bot as unknown as { memoryRules?: string }).memoryRules = [
        "规则 1：保持代码简洁。",
        "不要忘记同步 /Users/sen/.harness3/workbench/shared/index.md",
        "规则 2：测试先行。",
      ].join("\n");

      const proj: Project = {
        id: "proj_bit2go",
        name: "Bit2Go",
        description: "Bit2Go project",
        sharedMarkdown: "",
        normDocs: [
          {
            id: "norm_bit2go_mem",
            slot: "项目记忆",
            title: "Bit2Go 项目记忆",
            content: [
              "## Bit2Go 架构约定",
              "使用 pnpm workspace 管理多包。",
              "旧目录：/Users/sen/.harness3/workbench/bit2go",
              "索引文件 .chorus-file.json 已废弃",
              "",
              "## 发布流程",
              "通过 CI 自动构建。",
            ].join("\n"),
            alwaysLoad: true,
            order: 0,
            updatedAt: now,
          },
        ],
        botIds: [bot.id],
        memberBotIds: [bot.id],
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
      snap.projects.push(proj);
    });

    const snapCopy = store.getSnapshot();
    const changedFirst = stripLegacyChorusWorkspaceRefs(snapCopy);
    expect(changedFirst).toBe(true);

    const cleanedBot = snapCopy.bots[0]!;
    expect(cleanedBot.memoryGeneral).not.toContain(".harness3/workbench");
    expect(cleanedBot.memoryGeneral).not.toContain(".chorus-file.json");
    expect(cleanedBot.memoryGeneral).not.toContain("\n\n\n");
    expect(cleanedBot.memoryGeneral).toContain("# 通用规范");
    expect(cleanedBot.memoryGeneral).toContain("所有文档优先使用 3pace Docs 工具保存。");
    expect(cleanedBot.memoryGeneral).toContain("代码提交前必须执行 typecheck 和单测。");

    const cleanedRules = (cleanedBot as unknown as { memoryRules?: string }).memoryRules ?? "";
    expect(cleanedRules).not.toContain(".harness3/workbench");
    expect(cleanedRules).toContain("规则 1：保持代码简洁。");
    expect(cleanedRules).toContain("规则 2：测试先行。");

    const cleanedNorm = snapCopy.projects.find((p) => p.id === "proj_bit2go")?.normDocs?.[0]?.content ?? "";
    expect(cleanedNorm).not.toContain(".harness3/workbench");
    expect(cleanedNorm).not.toContain(".chorus-file.json");
    expect(cleanedNorm).toContain("## Bit2Go 架构约定");
    expect(cleanedNorm).toContain("使用 pnpm workspace 管理多包。");
    expect(cleanedNorm).toContain("## 发布流程");
    expect(cleanedNorm).toContain("通过 CI 自动构建。");

    // Idempotent on second run
    expect(stripLegacyChorusWorkspaceRefs(snapCopy)).toBe(false);

    // Reopening SQLite store runs cleanup automatically on startup and persists
    store.close();
    store = new ThreePaceStore(tmpDir);
    sync = new P2pSyncCoordinator(store);

    const reloadedSnap = store.getSnapshot();
    expect(reloadedSnap.bots[0]!.memoryGeneral).not.toContain(".harness3/workbench");
    expect(reloadedSnap.bots[0]!.memoryGeneral).not.toContain(".chorus-file.json");
    expect(reloadedSnap.bots[0]!.memoryGeneral).toContain("代码提交前必须执行 typecheck 和单测。");
    const reloadedNorm = reloadedSnap.projects.find((p) => p.id === "proj_bit2go")?.normDocs?.[0]?.content ?? "";
    expect(reloadedNorm).not.toContain(".harness3/workbench");
    expect(reloadedNorm).not.toContain(".chorus-file.json");
    expect(reloadedNorm).toContain("## 发布流程");
  });
});
