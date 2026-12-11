import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Bot } from "@3pace/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ThreePaceStore } from "../db.ts";
import {
  DEFAULT_ASSISTANT_HEARTBEAT_CONFIG,
  evaluateExternalEmailSignal,
  loadAssistantHeartbeatConfig,
  manageAssistantHeartbeat,
  runAssistantHeartbeatOnce,
  saveAssistantHeartbeatConfig,
} from "../runtime/assistant-heartbeat.ts";
import { buildSystemContext } from "../ai/runner.ts";

function seedAssistant(store: ThreePaceStore): { bot: Bot; dmThreadId: string } {
  const now = Date.now();
  const bot: Bot = {
    id: "bot_personal_assistant",
    name: "Partner",
    title: "Personal Assistant",
    ownerId: "me",
    ownerName: "Owner",
    ownerDeviceName: "Mac",
    dmThreadId: "thr_dm_partner",
    engine: "claude",
    model: "claude-sonnet-4-6",
    memoryGeneral: "",
    memoryOwnerPrivate: "",
    systemPrompt: "Helpful personal assistant",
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
  store.mutate("seed_assistant", (snap) => {
    snap.me.name = "Owner";
    snap.me.assistantBotId = bot.id;
    snap.bots.push(bot);
    snap.threads.push({
      id: bot.dmThreadId,
      kind: "bot_dm",
      title: bot.name,
      targetId: bot.id,
      pinned: false,
      hidden: false,
      unreadCount: 0,
      lastMessageAt: now,
      lastMessagePreview: "",
    });
    snap.messagesByThread[bot.dmThreadId] = [];
  });
  return { bot, dmThreadId: bot.dmThreadId };
}

describe("Calm Muse-Style Personal Assistant Proactive Mode", () => {
  let tmpDir: string;
  let store: ThreePaceStore;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "3pace-proactive-"));
    store = new ThreePaceStore(tmpDir);
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("defaults to balanced mode with morning & evening briefing times ['09:00', '21:00']", () => {
    expect(DEFAULT_ASSISTANT_HEARTBEAT_CONFIG.proactiveMode).toBe("balanced");
    expect(DEFAULT_ASSISTANT_HEARTBEAT_CONFIG.dailyBriefingTimes).toEqual(["09:00", "21:00"]);

    const loaded = loadAssistantHeartbeatConfig(tmpDir);
    expect(loaded.proactiveMode).toBe("balanced");
    expect(loaded.dailyBriefingTimes).toEqual(["09:00", "21:00"]);
    expect(loaded.toneStyle).toBe("");
  });

  it("100% silently swallows filtered/ignored emails and zero-action scheduled briefing slots", async () => {
    const { dmThreadId } = seedAssistant(store);
    const now = new Date(2026, 11, 10, 9, 2, 0); // 09:02 morning briefing slot

    // Seed only excluded/filtered emails (GitHub notifications & spam)
    fs.writeFileSync(
      path.join(tmpDir, "gmail-cache.json"),
      JSON.stringify([
        {
          id: "gh_notif_1",
          sourceChannel: "gmail",
          fromName: "GitHub <notifications@github.com>",
          subject: "[org/repo] New PR opened",
          body: "Someone opened a pull request.",
          unread: true,
          createdAt: now.getTime(),
        },
        {
          id: "promo_1",
          sourceChannel: "gmail",
          fromName: "Deals <promo@shop.example.com>",
          subject: "限时抢购 满减优惠券",
          body: "点击退订 unsubscribe",
          unread: true,
          createdAt: now.getTime(),
        },
      ]),
      "utf8",
    );

    saveAssistantHeartbeatConfig(tmpDir, {
      enabled: true,
      proactiveMode: "balanced",
      dailyBriefingTimes: ["09:00", "21:00"],
      excludeRules: ["github"],
    });

    const triggeredPrompts: string[] = [];
    const res = await runAssistantHeartbeatOnce(store, tmpDir, {
      force: false,
      now,
      triggerBotTurn: async (p) => {
        triggeredPrompts.push(p.prompt);
      },
    });

    expect(res.ok).toBe(true);
    expect(res.createdCount).toBe(0);
    expect(res.wokeAssistantBot).toBe(false);
    expect(triggeredPrompts).toHaveLength(0);

    // Zero user-facing messages and zero unread badge
    const snap = store.getSnapshot();
    const dmMsgs = snap.messagesByThread[dmThreadId] ?? [];
    expect(dmMsgs).toHaveLength(0);
    const dmThread = snap.threads.find((t) => t.id === dmThreadId)!;
    expect(dmThread.unreadCount).toBe(0);
    // Slot is still deduped silently
    expect(loadAssistantHeartbeatConfig(tmpDir).lastBriefingSlot).toBe("2026-12-10 09:00");
  });

  it("skips completely in reactive mode", async () => {
    seedAssistant(store);
    saveAssistantHeartbeatConfig(tmpDir, {
      enabled: true,
      proactiveMode: "reactive",
      dailyBriefingTimes: ["09:00", "21:00"],
    });

    const res = await runAssistantHeartbeatOnce(store, tmpDir, {
      force: false,
      now: new Date(2026, 11, 10, 9, 1, 0),
    });
    expect(res.ok).toBe(true);
    expect(res.skipped).toBe(true);
    expect(res.reason).toBe("reactive_mode");
  });

  it("in balanced mode outside briefing slots, stays quiet for routine emails but wakes with actionable triage prompt for urgent emails", async () => {
    const { dmThreadId } = seedAssistant(store);
    const afternoon = new Date(2026, 11, 10, 14, 30, 0);

    // 1. Routine non-urgent email -> filed quietly in mailbox, zero DM interruption
    fs.writeFileSync(
      path.join(tmpDir, "gmail-cache.json"),
      JSON.stringify([
        {
          id: "routine_mail_1",
          sourceChannel: "gmail",
          fromName: "Alex <alex@acme.example.com>",
          subject: "Monthly product digest",
          body: "Here is our monthly summary of product updates and blog posts.",
          unread: true,
          createdAt: afternoon.getTime(),
        },
      ]),
      "utf8",
    );

    saveAssistantHeartbeatConfig(tmpDir, {
      enabled: true,
      proactiveMode: "balanced",
      toneStyle: "像真人搭档，直接给结论和方案，少客套",
      dailyBriefingTimes: ["09:00", "21:00"],
    });

    const routinePrompts: string[] = [];
    const res1 = await runAssistantHeartbeatOnce(store, tmpDir, {
      force: true,
      now: afternoon,
      triggerBotTurn: async (p) => {
        routinePrompts.push(p.prompt);
      },
    });
    expect(res1.ok).toBe(true);
    expect(res1.createdCount).toBe(1);
    expect(res1.wokeAssistantBot).toBe(false);
    expect(routinePrompts).toHaveLength(0);
    expect(store.getSnapshot().messagesByThread[dmThreadId]).toHaveLength(0);

    // 2. Urgent email arrives -> immediately wakes assistant with actionable triage prompt + full body + toneStyle
    fs.writeFileSync(
      path.join(tmpDir, "gmail-cache.json"),
      JSON.stringify([
        {
          id: "urgent_mail_1",
          sourceChannel: "gmail",
          fromName: "Jordan <jordan@partner.example.com>",
          subject: "Urgent: Q4 contract deadline today 5pm",
          body: "Hi, legal needs final sign-off on clause 4.2 before 5pm today, otherwise launch slips by a week.",
          unread: true,
          createdAt: afternoon.getTime() + 1000,
        },
      ]),
      "utf8",
    );

    const urgentPrompts: string[] = [];
    const res2 = await runAssistantHeartbeatOnce(store, tmpDir, {
      force: true,
      now: new Date(afternoon.getTime() + 1000),
      triggerBotTurn: async (p) => {
        urgentPrompts.push(p.prompt);
      },
    });
    expect(res2.ok).toBe(true);
    expect(res2.wokeAssistantBot).toBe(true);
    expect(urgentPrompts).toHaveLength(1);
    const prompt = urgentPrompts[0]!;
    expect(prompt).toContain("像真人搭档，直接给结论和方案，少客套");
    expect(prompt).toContain("legal needs final sign-off on clause 4.2");
    expect(prompt).toContain("1–2 个可一键拍板的落地方案");
    expect(prompt).toContain("严禁播报任何已被过滤/忽略的邮件");
  });

  it("updates proactiveMode and toneStyle via manage_heartbeat and reflects toneStyle in assistant system prompt", () => {
    const { bot, dmThreadId } = seedAssistant(store);
    const res = manageAssistantHeartbeat(store, tmpDir, {
      action: "update",
      enabled: true,
      proactiveMode: "active",
      toneStyle: "简洁干脆，直接给选项",
      dailyBriefingTimes: ["08:30", "20:30"],
      excludeRules: ["newsletter"],
      includeRules: ["invoice"],
    });
    expect(res.ok).toBe(true);
    expect(res.config.proactiveMode).toBe("active");
    expect(res.config.toneStyle).toBe("简洁干脆，直接给选项");
    expect(res.config.dailyBriefingTimes).toEqual(["08:30", "20:30"]);
    expect(res.config.excludeRules).toEqual(["newsletter"]);
    expect(res.config.includeRules).toEqual(["invoice"]);

    const sigUrgent = evaluateExternalEmailSignal("Please check invoice #104", res.config);
    expect(sigUrgent.keep).toBe(true);
    expect(sigUrgent.urgent).toBe(true);

    const sigFiltered = evaluateExternalEmailSignal("Weekly newsletter digest", res.config);
    expect(sigFiltered.keep).toBe(false);

    const staticCtx = buildSystemContext(store.getSnapshot(), dmThreadId, bot, false, null, store);
    expect(staticCtx).toContain("[Personal Assistant Partner Style & Proactive Triage]");
    expect(staticCtx).toContain("简洁干脆，直接给选项");
    expect(staticCtx).toContain("100% silent filtering");
  });
});
