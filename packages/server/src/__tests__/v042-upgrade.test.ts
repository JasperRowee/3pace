import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ThreePaceStore } from "../db.ts";
import { startThreePaceServer } from "../index.ts";
import {
  CURATED_APPS,
  canonicalizeToolkitSlug,
} from "../runtime/composio.ts";
import { listImPlugins } from "../runtime/im-plugins.ts";
import {
  loadAssistantHeartbeatConfig,
  manageAssistantHeartbeat,
  runAssistantHeartbeatOnce,
  saveAssistantHeartbeatConfig,
} from "../runtime/assistant-heartbeat.ts";
import {
  TOOL_DESCRIPTORS,
  invokeRegisteredTool,
} from "../tool-registry.ts";

describe("3pace v0.4.2 Server Upgrade Deliverables", () => {
  let tmpDir: string;
  let store: ThreePaceStore;

  function seedAssistantAndThread(targetStore: ThreePaceStore): { botId: string; threadId: string } {
    const botId = "bot_assistant_v042";
    const threadId = "th_assistant_dm_v042";
    targetStore.mutate("seed_assistant_v042", (snap) => {
      snap.me.assistantBotId = botId;
      if (!snap.bots.some((b) => b.id === botId)) {
        snap.bots.push({
          id: botId,
          name: "个人助理",
          role: "Personal Assistant",
          engine: "mock",
          model: "mock",
          dmThreadId: threadId,
          status: "online",
          callPolicy: {
            allowedCallers: ["*"],
            allowChatAndRead: true,
            allowDocAndSheetWrite: true,
            allowBrowserAction: false,
            allowShell: false,
            allowOsControl: false,
          },
        } as never);
      }
      if (!snap.threads.some((t) => t.id === threadId)) {
        snap.threads.push({
          id: threadId,
          kind: "bot_dm",
          title: "个人助理",
          botId,
          unreadCount: 0,
          lastMessageAt: Date.now(),
          lastMessagePreview: "",
        } as never);
      }
      snap.messagesByThread[threadId] ??= [];
    });
    return { botId, threadId };
  }

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "3pace-v042-test-"));
    store = new ThreePaceStore(tmpDir);
    seedAssistantAndThread(store);
  });

  afterEach(() => {
    store.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  // =========================================================================
  // Deliverable 1: Composio App Catalog Cleanup & Expansion
  // =========================================================================
  describe("Deliverable 1: Composio App Catalog Cleanup & Expansion", () => {
    it("fixes the 5 misspelled slugs and keeps backward-compatible aliases", () => {
      const slugs = new Set(CURATED_APPS.map((a) => a.slug));

      // New canonical slugs present
      expect(slugs.has("google_analytics")).toBe(true);
      expect(slugs.has("google_maps")).toBe(true);
      expect(slugs.has("one_drive")).toBe(true);
      expect(slugs.has("microsoft_teams")).toBe(true);
      expect(slugs.has("googlebigquery")).toBe(true);

      // Old misspelled slugs not in CURATED_APPS
      expect(slugs.has("googleanalytics")).toBe(false);
      expect(slugs.has("googlemaps")).toBe(false);
      expect(slugs.has("onedrive")).toBe(false);
      expect(slugs.has("microsoftteams")).toBe(false);
      expect(slugs.has("bigquery")).toBe(false);

      // Backward-compatible aliases still canonicalize cleanly
      expect(canonicalizeToolkitSlug("googleanalytics")).toBe("google_analytics");
      expect(canonicalizeToolkitSlug("googlemaps")).toBe("google_maps");
      expect(canonicalizeToolkitSlug("onedrive")).toBe("one_drive");
      expect(canonicalizeToolkitSlug("microsoftteams")).toBe("microsoft_teams");
      expect(canonicalizeToolkitSlug("teams")).toBe("microsoft_teams");
      expect(canonicalizeToolkitSlug("bigquery")).toBe("googlebigquery");
    });

    it("removes all 25 unsupported slugs and removes the 苹果与本地 category", () => {
      const slugs = new Set(CURATED_APPS.map((a) => a.slug));
      const categories = new Set(CURATED_APPS.map((a) => a.category));

      expect(categories.has("苹果与本地" as never)).toBe(false);
      expect(categories.has("AI 与检索")).toBe(true);

      const removed25 = [
        // 8 Apple/Local
        "apple_calendar",
        "apple_reminders",
        "apple_notes",
        "apple_mail",
        "obsidian",
        "raycast",
        "shortcuts",
        "things",
        // 10 Dev/Infra
        "vercel",
        "netlify",
        "render",
        "railway",
        "newrelic",
        "postgres",
        "mysql",
        "mongodb",
        "redis",
        "aws",
        // 7 Social/Business
        "telegram",
        "instagram",
        "tiktok",
        "threads",
        "zapier",
        "quickbooks",
        "resend",
      ];
      for (const slug of removed25) {
        expect(slugs.has(slug), `expected unsupported slug ${slug} to be removed`).toBe(false);
      }
    });

    it("includes all 23 newly added official Composio toolkits with expected categories", () => {
      const bySlug = new Map(CURATED_APPS.map((a) => [a.slug, a]));
      const expectedAdditions: Array<[string, string]> = [
        ["outlook", "办公协作"],
        ["confluence", "办公协作"],
        ["docusign", "商业财务"],
        ["cal", "办公协作"],
        ["fireflies", "办公协作"],
        ["perplexityai", "AI 与检索"],
        ["firecrawl", "AI 与检索"],
        ["tavily", "AI 与检索"],
        ["serpapi", "AI 与检索"],
        ["mem0", "AI 与检索"],
        ["elevenlabs", "AI 与检索"],
        ["heygen", "AI 与检索"],
        ["mixpanel", "数据与云"],
        ["amplitude", "数据与云"],
        ["neon", "数据与云"],
        ["attio", "商业财务"],
        ["zoho", "商业财务"],
        ["zoho_books", "商业财务"],
        ["apollo", "商业财务"],
        ["klaviyo", "商业财务"],
        ["ahrefs", "数据与云"],
        ["semrush", "数据与云"],
        ["hackernews", "社交消息"],
      ];

      for (const [slug, expectedCategory] of expectedAdditions) {
        const entry = bySlug.get(slug);
        expect(entry, `expected toolkit ${slug} to be in CURATED_APPS`).toBeDefined();
        expect(entry?.category).toBe(expectedCategory);
      }
    });
  });

  // =========================================================================
  // Deliverable 2: Fix Telegram Fake Connected Status
  // =========================================================================
  describe("Deliverable 2: Telegram Fake Connected Status Fix", () => {
    it("never reports connected: true when im-plugins.json has stale phone number and no botToken in secrets", () => {
      fs.writeFileSync(
        path.join(tmpDir, "im-plugins.json"),
        JSON.stringify({
          version: 1,
          plugins: {
            telegram: {
              installed: true,
              enabled: true,
              connected: true,
              accountLabel: "+852 9123 4567",
            },
          },
        }),
        "utf8",
      );

      const plugins = listImPlugins(tmpDir);
      const tg = plugins.find((p) => p.id === "telegram");
      expect(tg).toBeDefined();
      expect(tg?.connected).toBe(false);
      expect(tg?.notes).toContain("@BotFather Bot Token");
      expect(tg?.notes).toContain("web.telegram.org");
    });

    it("reports connected: true when a real non-empty botToken exists in im-plugins-secrets.json", () => {
      fs.writeFileSync(
        path.join(tmpDir, "im-plugins.json"),
        JSON.stringify({
          version: 1,
          plugins: {
            telegram: {
              installed: true,
              enabled: true,
              connected: true,
              accountLabel: "@my_3pace_bot",
            },
          },
        }),
        "utf8",
      );
      fs.writeFileSync(
        path.join(tmpDir, "im-plugins-secrets.json"),
        JSON.stringify({
          version: 1,
          secrets: {
            telegram: {
              botToken: "123456:ABC-DEF1234ghIkl-zyx57W2v1u123ew11",
            },
          },
        }),
        "utf8",
      );

      const plugins = listImPlugins(tmpDir);
      const tg = plugins.find((p) => p.id === "telegram");
      expect(tg?.connected).toBe(true);
      expect(tg?.accountLabel).toBe("@my_3pace_bot");
    });
  });

  // =========================================================================
  // Deliverable 3: Muse-Style Light Heartbeat + manage_heartbeat Tool
  // =========================================================================
  describe("Deliverable 3: Light Personal Assistant Heartbeat & manage_heartbeat Tool", () => {
    it("drops noisy work-group routine failures and focuses on personal signals + dailyBriefingTimes dedupe", async () => {
      // Seed a failed routine in store — should NOT spam personal assistant heartbeat
      store.mutate("seed_failed_routine", (snap) => {
        snap.routines.push({
          id: "rt_noisy_work_01",
          name: "Nightly CI Monitor",
          cronExpr: "0 3 * * *",
          scheduleLabel: "每天 03:00",
          prompt: "Check CI",
          targetThreadId: snap.threads[0]!.id,
          enabled: true,
          lastStatus: "failed",
          lastRunAt: Date.now() - 60_000,
          lastSummary: "Build failed in work group",
        } as never);
      });

      // Seed a real external email needing reply
      fs.writeFileSync(
        path.join(tmpDir, "gmail-cache.json"),
        JSON.stringify([
          {
            id: "mail_001",
            sourceChannel: "gmail",
            fromName: "Alice",
            subject: "Urgent contract review",
            body: "Please approve the Q4 contract before 5pm.",
            unread: true,
            createdAt: Date.now(),
          },
        ]),
        "utf8",
      );

      // Seed a real connected Telegram bot + cached unread message
      fs.writeFileSync(
        path.join(tmpDir, "im-plugins.json"),
        JSON.stringify({
          version: 1,
          plugins: {
            telegram: { installed: true, enabled: true, connected: true, accountLabel: "@test_bot" },
          },
        }),
        "utf8",
      );
      fs.writeFileSync(
        path.join(tmpDir, "im-plugins-secrets.json"),
        JSON.stringify({
          version: 1,
          secrets: { telegram: { botToken: "999999:VALID_TOKEN" } },
        }),
        "utf8",
      );
      fs.writeFileSync(
        path.join(tmpDir, "telegram-updates-cache.json"),
        JSON.stringify({
          messages: [
            {
              id: "tg_msg_42",
              sender: "Bob",
              text: "Urgent: can we confirm tomorrow's flight?",
              timestamp: Date.now(),
              unread: true,
            },
          ],
        }),
        "utf8",
      );

      saveAssistantHeartbeatConfig(tmpDir, {
        enabled: true,
        intervalMinutes: 60,
        quietHoursStart: "23:00",
        quietHoursEnd: "08:00",
        dailyBriefingTimes: ["09:00", "21:00"],
        customChecks: [{ id: "chk_mail", title: "检查需回复邮件", enabled: true }],
      });

      const slotDate = new Date(2026, 11, 6, 9, 2, 0); // 2026-12-06 09:02 local
      const firstRun = await runAssistantHeartbeatOnce(store, tmpDir, { force: false, now: slotDate });
      expect(firstRun.ok).toBe(true);
      expect(firstRun.skipped).toBeUndefined();
      expect(firstRun.briefingSlot).toBe("2026-12-06 09:00");

      const inbox = store.getSnapshot().inbox ?? [];
      // No noisy routine alert
      expect(inbox.some((i) => i.id.startsWith("hb_rem_rt_"))).toBe(false);
      // Real external email + real Telegram highlight present
      expect(inbox.some((i) => i.id === "hb_mail_gmail_mail_001")).toBe(true);
      expect(inbox.some((i) => i.id === "hb_im_tg_tg_msg_42")).toBe(true);

      // Running again within the same 09:00 slot is deduped via lastBriefingSlot
      const loaded = loadAssistantHeartbeatConfig(tmpDir);
      expect(loaded.lastBriefingSlot).toBe("2026-12-06 09:00");
      const secondRun = await runAssistantHeartbeatOnce(store, tmpDir, {
        force: false,
        now: new Date(2026, 11, 6, 9, 5, 0),
      });
      expect(secondRun.skipped).toBe(true);
      expect(secondRun.reason).toBe("interval_not_elapsed");
    });

    it("exposes manage_heartbeat native tool, internal collab endpoint, and POST /api/assistant/heartbeat/test-briefing", async () => {
      expect(TOOL_DESCRIPTORS.some((t) => t.name === "manage_heartbeat")).toBe(true);

      const botId = store.getSnapshot().bots[0]!.id;
      const updateRes = invokeRegisteredTool(store, {
        tool: "manage_heartbeat",
        botId,
        args: {
          action: "update",
          enabled: true,
          intervalMinutes: 45,
          dailyBriefingTimes: ["09:00", "21:00"],
          excludeRules: ["工作群报错"],
        },
      });
      expect(updateRes.ok).toBe(true);

      const addCheckRes = invokeRegisteredTool(store, {
        tool: "manage_heartbeat",
        botId,
        args: {
          action: "add_check",
          title: "每天早上看需要回复的邮件",
          instruction: "只汇报真实客户或重要个人邮件",
        },
      });
      expect(addCheckRes.ok).toBe(true);
      const addedCheck = (addCheckRes.data as { check?: { id: string; title: string } })?.check;
      expect(addedCheck?.title).toBe("每天早上看需要回复的邮件");

      const getRes = manageAssistantHeartbeat(store, tmpDir, { action: "get" });
      expect(getRes.config.intervalMinutes).toBe(45);
      expect(getRes.config.dailyBriefingTimes).toEqual(["09:00", "21:00"]);
      expect(getRes.config.excludeRules).toContain("工作群报错");
      expect(getRes.config.customChecks?.length).toBe(1);

      // Remove check
      const rmRes = manageAssistantHeartbeat(store, tmpDir, { action: "remove_check", checkId: addedCheck!.id });
      expect(rmRes.ok).toBe(true);
      expect(rmRes.removed).toBe(true);
      expect(rmRes.config.customChecks?.length).toBe(0);

      // HTTP test-briefing & internal manage-heartbeat routes
      const app = await startThreePaceServer({ dataDir: tmpDir, port: 0, host: "127.0.0.1" });
      seedAssistantAndThread(app.store);
      try {
        const briefResp = await fetch(`${app.baseUrl}/api/assistant/heartbeat/test-briefing`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({}),
        });
        expect(briefResp.status).toBe(200);
        const briefJson = (await briefResp.json()) as { ok: boolean; messageId?: string; summary?: string };
        expect(briefJson.ok).toBe(true);
        expect(briefJson.messageId).toBeTruthy();
        expect(briefJson.summary).toBeTruthy();

        const internalResp = await fetch(`${app.baseUrl}/api/internal/collab/manage-heartbeat`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "trigger_briefing" }),
        });
        expect(internalResp.status).toBe(200);
        const internalJson = (await internalResp.json()) as { ok: boolean; messageId?: string };
        expect(internalJson.ok).toBe(true);
        expect(internalJson.messageId).toBeTruthy();
      } finally {
        await app.close();
      }
    });
  });

  // =========================================================================
  // Deliverable 4: Friend Bidirectional Remote Control Permissions API
  // =========================================================================
  describe("Deliverable 4: Friend Bidirectional Remote Control Permissions API", () => {
    it("reads, toggles, persists in SQLite KV (friend_rc_perms), and enforces incoming control rejection", async () => {
      const friendId = "fr_v042_alice";
      const friendNodeId = "node_v042_alice_123456";
      const app = await startThreePaceServer({ dataDir: tmpDir, port: 0, host: "127.0.0.1" });
      app.store.mutate("seed_friend", (snap) => {
        snap.friends.push({
          id: friendId,
          name: "Alice",
          irohNodeId: friendNodeId,
          status: "online",
          dmThreadId: "th_v042_alice",
          addedAt: Date.now(),
          remoteControlPolicy: "off",
        });
      });

      try {
        // 1. GET default permission (false)
        const get1 = await fetch(`${app.baseUrl}/api/friends/${friendId}/remote-control-permission`);
        expect(get1.status).toBe(200);
        const j1 = (await get1.json()) as {
          ok: boolean;
          friendId: string;
          allowIncomingControl: boolean;
          peerAllowsMyControl: boolean | null;
          peerAllowsOutgoingControl: boolean | null;
          peerOnline: boolean;
        };
        expect(j1).toEqual({
          ok: true,
          friendId,
          allowIncomingControl: false,
          peerAllowsMyControl: null,
          peerAllowsOutgoingControl: null,
          peerOnline: true,
        });

        // 2. PATCH to true -> persisted in SQLite KV friend_rc_perms
        const patchOn = await fetch(`${app.baseUrl}/api/friends/${friendId}/remote-control-permission`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ allowIncomingControl: true }),
        });
        expect(patchOn.status).toBe(200);
        const jOn = (await patchOn.json()) as {
          ok: boolean;
          allowIncomingControl: boolean;
          peerAllowsMyControl: boolean | null;
          peerAllowsOutgoingControl: boolean | null;
        };
        expect(jOn.ok).toBe(true);
        expect(jOn.allowIncomingControl).toBe(true);
        expect(jOn.peerAllowsMyControl).toBe(null);
        expect(jOn.peerAllowsOutgoingControl).toBe(null);

        const kvOn = app.store.getKv<Record<string, { allowIncomingControl: boolean }>>("friend_rc_perms");
        expect(kvOn?.[friendId]?.allowIncomingControl).toBe(true);

        // Incoming RC request is now allowed (pending approval under "ask")
        const reqAllowed = await fetch(`${app.baseUrl}/api/p2p/remote-control/request`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ fromNodeId: friendNodeId }),
        });
        expect(reqAllowed.status).toBe(200);
        const allowedJson = (await reqAllowed.json()) as { ok: boolean; status: string };
        expect(allowedJson.ok).toBe(true);
        expect(allowedJson.status).toBe("pending");

        // 3. PATCH back to false -> enforces 403 rejection on incoming RC request
        const patchOff = await fetch(`${app.baseUrl}/api/friends/${friendId}/remote-control-permission`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ allowIncomingControl: false }),
        });
        expect(patchOff.status).toBe(200);
        const kvOff = app.store.getKv<Record<string, { allowIncomingControl: boolean }>>("friend_rc_perms");
        expect(kvOff?.[friendId]?.allowIncomingControl).toBe(false);

        const reqDenied = await fetch(`${app.baseUrl}/api/p2p/remote-control/request`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ fromNodeId: friendNodeId }),
        });
        expect(reqDenied.status).toBe(403);
        const deniedJson = (await reqDenied.json()) as { ok: boolean; status: string };
        expect(deniedJson.ok).toBe(false);
        expect(deniedJson.status).toBe("disabled");
      } finally {
        await app.close();
      }
    });
  });

  // =========================================================================
  // Deliverable 5: Local File/URL Share Ingestion API
  // =========================================================================
  describe("Deliverable 5: Local File/URL Share Ingestion API (POST /api/share/ingest-files)", () => {
    it("ingests valid local files + text + url into thread attachments and rejects protected/missing paths", async () => {
      const sampleTxt = path.join(tmpDir, "notes.md");
      fs.writeFileSync(sampleTxt, "# Shared Notes\nHello from macOS Share Extension!", "utf8");
      const samplePng = path.join(tmpDir, "preview.png");
      // Minimal valid 1x1 PNG header bytes
      fs.writeFileSync(
        samplePng,
        Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64"),
      );

      const app = await startThreePaceServer({ dataDir: tmpDir, port: 0, host: "127.0.0.1" });
      const { threadId: activeThreadId } = seedAssistantAndThread(app.store);
      try {
        // 1. Valid ingestion
        const okRes = await fetch(`${app.baseUrl}/api/share/ingest-files`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            threadId: activeThreadId,
            filePaths: [sampleTxt, samplePng],
            text: "请帮我总结这些资料",
            url: "https://example.com/spec",
          }),
        });
        const okJson = (await okRes.json()) as {
          ok: boolean;
          messageId: string | null;
          uploadedCount: number;
          ingestedCount: number;
          error?: string;
          message: { id: string; text: string; attachments?: Array<{ kind: string; name: string; localPath?: string }> };
        };
        expect(okRes.status, JSON.stringify(okJson)).toBe(200);
        expect(okJson.ok).toBe(true);
        expect(okJson.uploadedCount).toBe(2);
        expect(okJson.ingestedCount).toBe(2);
        expect(okJson.messageId).toBe(okJson.message.id);
        expect(okJson.message.text).toContain("请帮我总结这些资料");
        expect(okJson.message.text).toContain("https://example.com/spec");
        expect(okJson.message.attachments).toHaveLength(2);
        expect(okJson.message.attachments?.find((a) => a.name === "preview.png")?.kind).toBe("image");
        expect(okJson.message.attachments?.find((a) => a.name === "notes.md")?.kind).toBe("file");

        // 2. Rejects non-existent file (400)
        const missingRes = await fetch(`${app.baseUrl}/api/share/ingest-files`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            threadId: activeThreadId,
            filePaths: [path.join(tmpDir, "does-not-exist.pdf")],
          }),
        });
        expect(missingRes.status).toBe(400);

        // 3. Rejects protected paths (403)
        const protectedPaths = [
          "/Applications/3pace.app",
          "/Applications/Foo.app/Contents/Info.plist",
          "/System/Library/CoreServices/SystemVersion.plist",
          "/Library/Preferences/SystemConfiguration/preferences.plist",
          path.join(os.homedir(), ".ssh", "id_rsa"),
          path.join(os.homedir(), ".3pace", "p2p-secret.key"),
        ];
        for (const p of protectedPaths) {
          const rejRes = await fetch(`${app.baseUrl}/api/share/ingest-files`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ threadId: activeThreadId, filePaths: [p] }),
          });
          expect(rejRes.status, `expected protected path ${p} to be rejected with 403`).toBe(403);
        }

        // 4. Rejects > 20 files with HTTP 400
        const tooManyPaths = Array.from({ length: 21 }, (_, idx) => path.join(tmpDir, `file-${idx}.txt`));
        const capRes = await fetch(`${app.baseUrl}/api/share/ingest-files`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ threadId: activeThreadId, filePaths: tooManyPaths }),
        });
        expect(capRes.status).toBe(400);
      } finally {
        await app.close();
      }
    });
  });
});
