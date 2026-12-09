import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Bot } from "@3pace/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ThreePaceStore } from "../db.ts";
import { postThreadMessage } from "../chat-engine.ts";
import { resolveTurnWorkflowSnapshot } from "../ai/runner.ts";
import {
  runAssistantHeartbeatOnce,
  saveAssistantHeartbeatConfig,
} from "../runtime/assistant-heartbeat.ts";

function seedLocalBotAndGroup(store: ThreePaceStore): {
  bot: Bot;
  dmThreadId: string;
  groupThreadId: string;
} {
  const now = Date.now();
  const bot: Bot = {
    id: "bot_v074_celine",
    name: "Celine",
    title: "Assistant",
    ownerId: "me",
    ownerName: "Jasper",
    ownerDeviceName: "Mac",
    dmThreadId: "thr_dm_bot_v074_celine",
    engine: "claude",
    model: "claude-sonnet-4-6",
    memoryGeneral: "",
    memoryOwnerPrivate: "",
    systemPrompt: "Test assistant",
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
  };
  const groupThreadId = "thr_grp_v074";
  store.mutate("seed_v074", (snap) => {
    snap.me.assistantBotId = bot.id;
    snap.bots.push(bot);
    snap.threads.push(
      {
        id: bot.dmThreadId,
        kind: "bot_dm",
        title: bot.name,
        targetId: bot.id,
        pinned: false,
        hidden: false,
        unreadCount: 0,
        lastMessageAt: now,
        lastMessagePreview: "",
      },
      {
        id: groupThreadId,
        kind: "group",
        title: "Bit2Go 工作群",
        targetId: "grp_v074",
        pinned: false,
        hidden: false,
        unreadCount: 0,
        lastMessageAt: now,
        lastMessagePreview: "",
      },
    );
    snap.groups.push({
      id: "grp_v074",
      name: "Bit2Go 工作群",
      threadId: groupThreadId,
      memberFriendIds: [],
      memberBotIds: [bot.id],
      defaultResponder: { kind: "auto" },
      approvalPolicy: "strict",
      discussionState: { enabled: true, style: "free" },
      createdAt: now,
      updatedAt: now,
    });
    snap.messagesByThread[bot.dmThreadId] = [];
    snap.messagesByThread[groupThreadId] = [];
  });
  return { bot, dmThreadId: bot.dmThreadId, groupThreadId };
}

describe("v0.7.4 Track 1: 3-Mode Permission & Celine Approval-Card DM Suppression", () => {
  let tmpDir: string;
  let store: ThreePaceStore;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "3pace-v074-t1-"));
    store = new ThreePaceStore(tmpDir);
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("supports permissionMode='discuss' | 'approval' | 'full_auto' and stays backward-compatible when omitted", async () => {
    const { dmThreadId, groupThreadId } = seedLocalBotAndGroup(store);

    // 1. Snapshot resolution for all 3 modes even on a strict group with discussionState.enabled=true
    const strictSnap = store.getSnapshot();
    expect(
      resolveTurnWorkflowSnapshot(strictSnap, groupThreadId, { permissionMode: "discuss" }).workflowTopMode,
    ).toBe("discuss");
    expect(
      resolveTurnWorkflowSnapshot(strictSnap, groupThreadId, { permissionMode: "approval" }).approvalMode,
    ).toBe("on");
    expect(
      resolveTurnWorkflowSnapshot(strictSnap, groupThreadId, { permissionMode: "full_auto" }).approvalMode,
    ).toBe("off");

    // 2. End-to-end postThreadMessage with customRunner capturing readOnly & autoApprove
    const captured: Array<{
      mode: string;
      readOnly?: boolean;
      autoApprove?: boolean;
      permissionMode?: string;
    }> = [];

    const runAndWait = async (
      mode: "discuss" | "approval" | "full_auto" | undefined,
      text: string,
    ) => {
      let resolveDone!: () => void;
      const done = new Promise<void>((r) => {
        resolveDone = r;
      });
      postThreadMessage(
        store,
        dmThreadId,
        {
          text,
          ...(mode ? { permissionMode: mode } : {}),
        },
        {
          customRunner: async (ctx) => {
            captured.push({
              mode: mode ?? "omitted",
              readOnly: ctx.readOnly,
              autoApprove: ctx.autoApprove,
              permissionMode: ctx.permissionMode,
            });
            resolveDone();
            return "已完成分析";
          },
        },
      );
      await done;
      await new Promise((r) => setTimeout(r, 40));
    };

    await runAndWait("discuss", "讨论一下这个架构方案");
    await runAndWait("full_auto", "请直接修改 src/app.ts 修复空指针");
    await runAndWait("approval", "请修改 src/app.ts 重构路由");
    await runAndWait(undefined, "你好，介绍一下当前状态");

    expect(captured[0]).toMatchObject({
      mode: "discuss",
      readOnly: true,
      autoApprove: false,
      permissionMode: "discuss",
    });
    expect(captured[1]).toMatchObject({
      mode: "full_auto",
      readOnly: false,
      autoApprove: true,
      permissionMode: "full_auto",
    });
    expect(captured[2]).toMatchObject({
      mode: "approval",
      readOnly: false,
      autoApprove: false,
      permissionMode: "approval",
    });
    expect(captured[3]).toMatchObject({
      mode: "omitted",
      readOnly: false,
    });
    expect(captured[3]?.autoApprove).toBeUndefined();
    expect(captured[3]?.permissionMode).toBeUndefined();

    // Verify approval mode created a liveTaskCard with approvalRequired = true
    const afterSnap = store.getSnapshot();
    const approvalCard = (afterSnap.taskLines ?? []).find((tl) =>
      tl.title.includes("重构路由"),
    );
    expect(approvalCard?.liveTaskCard?.approvalRequired).toBe(true);
  });

  it("keeps pending approval cards in Inbox without sending redundant Celine DM broadcasts", async () => {
    const { bot, dmThreadId, groupThreadId } = seedLocalBotAndGroup(store);

    // Seed a pending approval ActionCard in a group chat
    store.mutate("seed_pending_approval_card", (s) => {
      (s.messagesByThread[groupThreadId] ??= []).push({
        id: "msg_pending_card_1",
        threadId: groupThreadId,
        role: "bot",
        senderBotId: bot.id,
        senderName: "Cindy",
        kind: "action_card",
        text: "Bit2Go 净资产快照修复待审批",
        actionCard: {
          id: "card_bit2go_1",
          kind: "permission_confirm",
          surface: "shell",
          botId: bot.id,
          botName: "Cindy",
          targetName: "Bit2Go 净资产快照修复",
          actionSummary: "Cindy 正在跟进，等待审批写入",
          status: "pending",
        },
        createdAt: Date.now(),
      });
    });

    const dmCountBefore = (store.getSnapshot().messagesByThread[dmThreadId] ?? []).length;
    const triggeredPrompts: string[] = [];

    saveAssistantHeartbeatConfig(tmpDir, { enabled: true });
    const res = await runAssistantHeartbeatOnce(store, tmpDir, {
      force: true,
      triggerBotTurn: async (payload) => {
        triggeredPrompts.push(payload.prompt);
      },
    });

    expect(res.ok).toBe(true);
    // Still recorded in Inbox for unified Inbox 「审批」 tab
    const inbox = store.getSnapshot().inbox ?? [];
    expect(inbox.some((i) => i.id === "hb_rem_card_card_bit2go_1" && i.status === "pending")).toBe(true);
    // ZERO redundant Celine DM broadcast or AI wake-up!
    expect(res.wokeAssistantBot).toBe(false);
    expect(triggeredPrompts.length).toBe(0);
    const dmCountAfter = (store.getSnapshot().messagesByThread[dmThreadId] ?? []).length;
    expect(dmCountAfter).toBe(dmCountBefore);
  });
});
