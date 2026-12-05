import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  acquireEngineIpSlot,
  addEngineAccount,
  buildEngineLoginCommand,
  clearAccountRateLimitCooldowns,
  deleteEngineAccount,
  detectProfileDirAuthenticated,
  findNextAvailableSameEngineAccount,
  getEngineStatuses,
  isRateLimitOrQuotaError,
  markAccountRateLimited,
  resolveAccountExecutionContext,
  updateEngineAccount,
} from "./ai/engines.ts";
import type { ServerEvent } from "@3pace/shared";
import { buildSplitPromptContext, createBuiltinAgenticToolExecutor } from "./ai/runner.ts";
import { buildCliEngineArgs } from "./ai/stream-exec.ts";
import { ThreePaceStore } from "./db.ts";
import { getP2pSyncCoordinator } from "./p2p/sync.ts";
import { createRequestHandler } from "./routes.ts";
import {
  IM_PLUGIN_IDS,
  installImPlugin,
  listImPlugins,
  queryImPluginMessages,
  startImPluginLogin,
} from "./runtime/im-plugins.ts";
import { TOOL_DESCRIPTORS } from "./tool-registry.ts";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  clearAccountRateLimitCooldowns();
  delete process.env.THREE_PACE_TELEGRAM_API_BASE;
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  }
});

describe("Multi-account isolation, anti-risk-control, failover & real IM plugins", () => {
  it("1. Rejects false-positive auth (.claude.json startup, .grok/config.toml, empty .config) and includes $HOME/.antigravity/bin", () => {
    const claudeDir = makeTempDir("3pace-auth-claude-");
    // Empty startup .claude.json must NOT count as authenticated
    fs.writeFileSync(path.join(claudeDir, ".claude.json"), JSON.stringify({ numStartups: 1, theme: "dark" }), "utf8");
    expect(detectProfileDirAuthenticated("claude", claudeDir)).toBe(false);

    // Real oauthAccount payload in .claude.json counts as authenticated
    fs.writeFileSync(
      path.join(claudeDir, ".claude.json"),
      JSON.stringify({ numStartups: 2, oauthAccount: { emailAddress: "dev@example.com" } }),
      "utf8",
    );
    expect(detectProfileDirAuthenticated("claude", claudeDir)).toBe(true);

    const grokDir = makeTempDir("3pace-auth-grok-");
    fs.mkdirSync(path.join(grokDir, ".grok"), { recursive: true });
    fs.writeFileSync(path.join(grokDir, ".grok", "config.toml"), "model = 'grok-4-7'\n", "utf8");
    expect(detectProfileDirAuthenticated("grok", grokDir)).toBe(false);

    // Empty auth.json {} must still be rejected
    fs.writeFileSync(path.join(grokDir, ".grok", "auth.json"), "{}", "utf8");
    expect(detectProfileDirAuthenticated("grok", grokDir)).toBe(false);

    // Real auth.json token counts as authenticated
    fs.writeFileSync(path.join(grokDir, ".grok", "auth.json"), JSON.stringify({ access_token: "xai_tok_123" }), "utf8");
    expect(detectProfileDirAuthenticated("grok", grokDir)).toBe(true);

    // Empty .config directory must NEVER trigger authenticated = true for antigravity/gemini
    const agyDir = makeTempDir("3pace-auth-agy-");
    fs.mkdirSync(path.join(agyDir, ".config"), { recursive: true });
    fs.writeFileSync(path.join(agyDir, ".config", "dummy.txt"), "not auth", "utf8");
    expect(detectProfileDirAuthenticated("antigravity", agyDir)).toBe(false);
    expect(detectProfileDirAuthenticated("gemini", agyDir)).toBe(false);

    // Antigravity login command bootstraps $HOME/.antigravity/bin and launches interactive `agy` directly (NEVER `agy auth login`)
    const cmd = buildEngineLoginCommand("antigravity", agyDir, true);
    expect(cmd).toContain("$HOME/.antigravity/bin");
    expect(cmd).toContain("command -v agy");
    expect(cmd).not.toContain("agy auth login");
    expect(cmd.trimEnd().endsWith("agy")).toBe(true);

    const acpCmd = buildEngineLoginCommand("antigravity-acp", agyDir, true);
    expect(acpCmd).not.toContain("agy auth login");
    expect(acpCmd.trimEnd().endsWith("agy")).toBe(true);

    const geminiCmd = buildEngineLoginCommand("gemini", agyDir, true);
    expect(geminiCmd.trimEnd().endsWith("gemini")).toBe(true);

    // Antigravity exposes supportsMultiLocalOAuth: false while Claude/Codex/Gemini/Grok expose true
    const dataDir = makeTempDir("3pace-eng-meta-");
    const statuses = getEngineStatuses(dataDir);
    expect(statuses.find((s) => s.engine === "antigravity")?.supportsMultiLocalOAuth).toBe(false);
    expect(statuses.find((s) => s.engine === "antigravity-acp")?.supportsMultiLocalOAuth).toBe(false);
    expect(statuses.find((s) => s.engine === "claude")?.supportsMultiLocalOAuth).toBe(true);
    expect(statuses.find((s) => s.engine === "codex")?.supportsMultiLocalOAuth).toBe(true);
  });

  it("2. Supports clean pending account lifecycle, optional renewalDay on all engines, and proxy env injection", () => {
    const dataDir = makeTempDir("3pace-acct-life-");

    // Pending account is not authenticated and can be cleanly cancelled/deleted
    const pendingRes = addEngineAccount(dataDir, {
      engine: "claude",
      label: "Pending Claude",
      pending: true,
      renewalDay: 15,
      proxyUrl: "http://127.0.0.1:7890",
    });
    expect(pendingRes.account.pending).toBe(true);
    expect(pendingRes.account.authenticated).toBe(false);
    expect(pendingRes.account.renewalDay).toBe(15);
    expect(pendingRes.account.proxyUrl).toBe("http://127.0.0.1:7890");

    // Proxy env vars are injected cleanly
    const ctx = resolveAccountExecutionContext(dataDir, "claude", pendingRes.account.id);
    expect(ctx.env.HTTP_PROXY).toBe("http://127.0.0.1:7890");
    expect(ctx.env.HTTPS_PROXY).toBe("http://127.0.0.1:7890");
    expect(ctx.env.ALL_PROXY).toBe("http://127.0.0.1:7890");
    expect(ctx.env.http_proxy).toBe("http://127.0.0.1:7890");
    expect(ctx.env.https_proxy).toBe("http://127.0.0.1:7890");
    expect(ctx.env.all_proxy).toBe("http://127.0.0.1:7890");

    // Custom renewalDay shows renewalDaySource: "custom" on Claude
    const claudeStatus = getEngineStatuses(dataDir).find((s) => s.engine === "claude");
    const accInStatus = claudeStatus?.accounts?.find((a) => a.id === pendingRes.account.id);
    expect(accInStatus?.renewalDay).toBe(15);
    expect(accInStatus?.renewalDaySource).toBe("custom");

    // Cancelling deletes both account record and profileDir
    deleteEngineAccount(dataDir, pendingRes.account.id);
    expect(fs.existsSync(pendingRes.account.profileDir)).toBe(false);
    const afterDel = getEngineStatuses(dataDir).find((s) => s.engine === "claude");
    expect(afterDel?.accounts?.some((a) => a.id === pendingRes.account.id)).toBe(false);
  });

  it("3. Serializes same-engine different accounts on same IP while allowing distinct proxies concurrently", async () => {
    const events: string[] = [];

    // Two different accounts with NO proxy (same direct IP) must serialize
    const releaseA = await acquireEngineIpSlot("claude", "acc_a", null);
    events.push("a_start");

    const bPromise = acquireEngineIpSlot("claude", "acc_b", null).then((releaseB) => {
      events.push("b_start");
      releaseB();
      events.push("b_end");
    });

    await new Promise((r) => setTimeout(r, 20));
    expect(events).toEqual(["a_start"]);

    // Meanwhile, acc_c with a DISTINCT proxyUrl executes concurrently without waiting for acc_a
    const releaseC = await acquireEngineIpSlot("claude", "acc_c", "http://127.0.0.1:9999");
    events.push("c_start");
    releaseC();
    events.push("c_end");
    expect(events).toEqual(["a_start", "c_start", "c_end"]);

    releaseA();
    await bPromise;
    expect(events).toEqual(["a_start", "c_start", "c_end", "b_start", "b_end"]);
  });

  it("4. Same-engine failover skips rate-limited & pending accounts and picks authenticated backup", () => {
    const dataDir = makeTempDir("3pace-failover-");
    const acc1 = addEngineAccount(dataDir, {
      engine: "openai",
      label: "OpenAI Primary",
      apiKey: "sk-primary-111",
    }).account;
    const acc2 = addEngineAccount(dataDir, {
      engine: "openai",
      label: "OpenAI Backup",
      apiKey: "sk-backup-222",
    }).account;
    const accPending = addEngineAccount(dataDir, {
      engine: "openai",
      label: "OpenAI Pending",
      pending: true,
    }).account;

    expect(isRateLimitOrQuotaError(new Error("HTTP 429 Too Many Requests"))).toBe(true);
    expect(isRateLimitOrQuotaError(new Error("insufficient_quota"))).toBe(true);
    expect(isRateLimitOrQuotaError(new Error("syntax error"))).toBe(false);

    // Excluding acc1 should pick acc2 (never accPending)
    const picked = findNextAvailableSameEngineAccount(dataDir, "openai", acc1.id);
    expect(picked?.id).toBe(acc2.id);

    // After marking acc2 rate-limited, no other authenticated openai account remains
    markAccountRateLimited("openai", acc2.id, 60_000);
    const pickedAfterLimit = findNextAvailableSameEngineAccount(dataDir, "openai", acc1.id);
    expect(pickedAfterLimit).toBeNull();
    expect(accPending.pending).toBe(true);

    // Updating proxyUrl via updateEngineAccount persists cleanly
    const updated = updateEngineAccount(dataDir, acc2.id, { proxyUrl: "socks5://127.0.0.1:1080" });
    expect(updated.account?.proxyUrl).toBe("socks5://127.0.0.1:1080");
  });

  it("5. IM plugins expose setupGuide on all 7 plugins, WhatsApp is honest, and Telegram validates real Bot Token + reads cached getUpdates via im_read_messages", async () => {
    const dataDir = makeTempDir("3pace-im-tg-");

    // All 7 IM plugins must expose structured setupGuide
    const plugins = listImPlugins(dataDir);
    expect(plugins.length).toBe(IM_PLUGIN_IDS.length);
    for (const p of plugins) {
      expect(p.setupGuide).toBeDefined();
      expect(Array.isArray(p.setupGuide?.steps)).toBe(true);
      expect((p.setupGuide?.steps.length ?? 0) >= 2).toBe(true);
    }

    // WhatsApp must NOT reference @lharries/whatsapp-mcp or raw whatsapp_qr_bridge_required
    const wa = plugins.find((p) => p.id === "whatsapp");
    expect(wa?.installCommand).toBeUndefined();
    const waInstall = await installImPlugin(dataDir, "whatsapp");
    expect(waInstall.ok).toBe(false);
    expect(waInstall.error).not.toContain("@lharries/whatsapp-mcp");
    const waLogin = await startImPluginLogin(dataDir, "whatsapp");
    expect(waLogin.ok).toBe(false);
    expect(waLogin.error).not.toBe("whatsapp_qr_bridge_required");
    expect(waLogin.message).toContain("WhatsApp");

    // Start local mock Telegram Bot API server
    let getUpdatesCalls = 0;
    const server = http.createServer((req, res) => {
      const url = req.url ?? "";
      res.setHeader("Content-Type", "application/json");
      if (url === "/botVALID_TOKEN/getMe") {
        res.statusCode = 200;
        res.end(JSON.stringify({ ok: true, result: { id: 999, is_bot: true, first_name: "ThreePaceBot", username: "threepace_test_bot" } }));
        return;
      }
      if (url === "/botBAD_TOKEN/getMe") {
        res.statusCode = 401;
        res.end(JSON.stringify({ ok: false, description: "Unauthorized" }));
        return;
      }
      if (url.startsWith("/botVALID_TOKEN/getUpdates")) {
        getUpdatesCalls += 1;
        res.statusCode = 200;
        if (getUpdatesCalls === 1) {
          res.end(
            JSON.stringify({
              ok: true,
              result: [
                {
                  update_id: 101,
                  message: {
                    message_id: 1,
                    date: 1733370000,
                    from: { first_name: "Alice", username: "alice_dev" },
                    chat: { id: -1001, title: "Product Sync" },
                    text: "Please review the Q4 launch checklist",
                  },
                },
              ],
            }),
          );
        } else {
          // Second poll returns empty updates — cached message must still be preserved!
          res.end(JSON.stringify({ ok: true, result: [] }));
        }
        return;
      }
      res.statusCode = 404;
      res.end(JSON.stringify({ ok: false, description: "Not Found" }));
    });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const addr = server.address();
    const port = typeof addr === "object" && addr ? addr.port : 0;
    process.env.THREE_PACE_TELEGRAM_API_BASE = `http://127.0.0.1:${port}`;

    try {
      // Legacy apiId/apiHash/phone without botToken must NOT fake connected=true
      const legacyRes = await startImPluginLogin(dataDir, "telegram", {
        apiId: "12345",
        apiHash: "0123456789abcdef0123456789abcdef",
        phone: "+14155552671",
      });
      expect(legacyRes.ok).toBe(false);
      expect(legacyRes.plugin.connected).toBe(false);

      // Invalid botToken must fail validation and never set connected=true
      const badRes = await startImPluginLogin(dataDir, "telegram", { botToken: "BAD_TOKEN" });
      expect(badRes.ok).toBe(false);
      expect(badRes.plugin.connected).toBe(false);

      // Valid botToken passes real getMe verification
      const okRes = await startImPluginLogin(dataDir, "telegram", { botToken: "VALID_TOKEN" });
      expect(okRes.ok).toBe(true);
      expect(okRes.plugin.connected).toBe(true);
      expect(okRes.plugin.accountLabel).toBe("@threepace_test_bot");

      // First query fetches real updates and caches them
      const firstQuery = await queryImPluginMessages(dataDir, "telegram", { query: "Q4", limit: 10 });
      expect(firstQuery.ok).toBe(true);
      expect(firstQuery.messages.length).toBe(1);
      expect(firstQuery.messages[0]?.sender).toBe("Alice");
      expect(firstQuery.messages[0]?.chat).toBe("Product Sync");
      expect(firstQuery.messages[0]?.text).toContain("Q4 launch checklist");

      // Second query still returns cached message even when getUpdates returns []
      const secondQuery = await queryImPluginMessages(dataDir, "telegram", { limit: 10 });
      expect(secondQuery.ok).toBe(true);
      expect(secondQuery.messages.length).toBe(1);

      // Builtin agentic tool `im_read_messages` is registered and executes against real Telegram cache
      expect(TOOL_DESCRIPTORS.some((t) => t.name === "im_read_messages")).toBe(true);
      const store = new ThreePaceStore(dataDir);
      try {
        const executor = createBuiltinAgenticToolExecutor(store, dataDir, false);
        const toolRaw = await executor("im_read_messages", { pluginId: "telegram", query: "launch" });
        const toolParsed = JSON.parse(toolRaw) as { ok: boolean; count: number; messages: Array<{ text: string }> };
        expect(toolParsed.ok).toBe(true);
        expect(toolParsed.count).toBe(1);
        expect(toolParsed.messages[0]?.text).toContain("Q4 launch checklist");
      } finally {
        store.close();
      }
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("5. Read receipts (POST /api/threads/:threadId/read + P2P sync), batch forward (separate & merged), and CLI read-only anti-clash", async () => {
    const dataDir = makeTempDir("3pace-receipt-fwd-");
    const store = new ThreePaceStore(dataDir);
    let port = 0;
    const handler = createRequestHandler(store, () => port);
    const server = http.createServer((req, res) => {
      void handler(req, res);
    });

    await new Promise<void>((resolve) => {
      server.listen(0, "127.0.0.1", () => {
        const addr = server.address();
        port = typeof addr === "object" && addr ? addr.port : 0;
        resolve();
      });
    });

    const baseUrl = `http://127.0.0.1:${port}`;
    const postJson = async <T,>(urlPath: string, body: Record<string, unknown>): Promise<{ status: number; data: T }> => {
      const resp = await fetch(`${baseUrl}${urlPath}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = (await resp.json()) as T;
      return { status: resp.status, data };
    };

    try {
      // Seed an accepted friend, DM thread, and a shared group
      const friendNodeId = "iroh://peer_receipt_node_001";
      const strangerNodeId = "iroh://stranger_node_999";
      const setup = store.mutate("test_setup", (snap) => {
        if (snap.bots.length === 0) {
          snap.bots.push(
            {
              id: "bot_test_lead",
              name: "LeadBot",
              title: "Architect",
              ownerId: snap.me.id,
              ownerName: snap.me.name,
              ownerDeviceName: snap.me.deviceName,
              engine: "claude",
              model: "claude-sonnet-4-5",
              memoryGeneral: "",
              memoryOwnerPrivate: "",
              systemPrompt: "You are LeadBot.",
              callPolicy: {
                allowedCallers: ["*"],
                allowChatAndRead: true,
                allowDocAndSheetWrite: true,
                allowShellExecution: false,
                allowMiniAppWrite: false,
                allowBrowserControl: false,
                exposeOwnerPrivateMemoryInGroups: false,
              },
              skillIds: [],
              busy: false,
              dmThreadId: "thr_bot_test_lead",
              createdAt: Date.now() - 10_000,
            },
            {
              id: "bot_test_peer",
              name: "HelperBot",
              title: "Reviewer",
              ownerId: snap.me.id,
              ownerName: snap.me.name,
              ownerDeviceName: snap.me.deviceName,
              engine: "codex",
              model: "gpt-5.4",
              memoryGeneral: "",
              memoryOwnerPrivate: "",
              systemPrompt: "You are HelperBot.",
              callPolicy: {
                allowedCallers: ["*"],
                allowChatAndRead: true,
                allowDocAndSheetWrite: true,
                allowShellExecution: false,
                allowMiniAppWrite: false,
                allowBrowserControl: false,
                exposeOwnerPrivateMemoryInGroups: false,
              },
              skillIds: [],
              busy: false,
              dmThreadId: "thr_bot_test_peer",
              createdAt: Date.now() - 10_000,
            },
          );
        }
        snap.friends.push({
          id: "fr_peer_1",
          name: "Peer Alice",
          irohNodeId: friendNodeId,
          status: "online",
          dmThreadId: "thr_dm_fr_peer_1",
          addedAt: Date.now() - 10_000,
        });
        snap.threads.push({
          id: "thr_dm_fr_peer_1",
          kind: "friend_dm",
          targetId: "fr_peer_1",
          title: "Peer Alice",
          pinned: false,
          hidden: false,
          unreadCount: 3,
          lastMessagePreview: "hi",
          lastMessageAt: Date.now() - 1000,
        });
        snap.messagesByThread["thr_dm_fr_peer_1"] = [
          {
            id: "msg_dm_1",
            threadId: "thr_dm_fr_peer_1",
            role: "user",
            senderUserId: "fr_peer_1",
            senderName: "Peer Alice",
            kind: "text",
            text: "First DM message",
            createdAt: 1_700_000_001_000,
          },
          {
            id: "msg_dm_2",
            threadId: "thr_dm_fr_peer_1",
            role: "user",
            senderUserId: snap.me.id,
            senderName: snap.me.name,
            kind: "text",
            text: "Second DM message",
            createdAt: 1_700_000_002_000,
          },
        ];
        snap.groups.push({
          id: "grp_shared_1",
          name: "Shared Group",
          memberFriendIds: ["fr_peer_1"],
          memberBotIds: [snap.bots[0]!.id],
          defaultResponder: { kind: "mention_only" },
          threadId: "thr_grp_shared_1",
          createdAt: Date.now() - 5000,
        });
        snap.threads.push({
          id: "thr_grp_shared_1",
          kind: "group",
          targetId: "grp_shared_1",
          title: "Shared Group",
          pinned: false,
          hidden: false,
          unreadCount: 0,
          lastMessagePreview: "",
          lastMessageAt: Date.now() - 5000,
        });
        snap.messagesByThread["thr_grp_shared_1"] = [];
        return { meId: snap.me.id, bot: snap.bots[0]! };
      });

      // 1) POST /api/threads/:threadId/read resets unreadCount and records local receipt monotonically
      const readRes = await postJson<{
        ok: boolean;
        thread: { unreadCount: number; readReceipts?: Record<string, { lastReadMessageId?: string | null; lastReadAt: number }> };
        receipt: { userId: string; lastReadMessageId?: string | null; lastReadAt: number };
      }>("/api/threads/thr_dm_fr_peer_1/read", {});
      expect(readRes.status).toBe(200);
      expect(readRes.data.ok).toBe(true);
      expect(readRes.data.thread.unreadCount).toBe(0);
      expect(readRes.data.receipt.userId).toBe(setup.meId);
      expect(readRes.data.receipt.lastReadMessageId).toBe("msg_dm_2");

      // 2) Incoming P2P read receipt broadcasts SSE `thread_read_receipt` and enforces monotonic lastReadAt + membership
      const receivedEvents: ServerEvent[] = [];
      const unsub = store.subscribe((evt) => receivedEvents.push(evt));
      try {
        const p2pReceiptTs = Date.now() + 5000;
        const incomingRes = await postJson<{ ok: boolean; threadId?: string; skippedStale?: boolean }>(
          "/api/p2p/sync/read-receipt",
          {
            fromNodeId: friendNodeId,
            fromName: "Peer Alice",
            threadId: "thr_dm_remote_different_id",
            groupId: null,
            lastReadMessageId: "msg_dm_2",
            lastReadAt: p2pReceiptTs,
          },
        );
        expect(incomingRes.status).toBe(200);
        expect(incomingRes.data.ok).toBe(true);
        expect(incomingRes.data.threadId).toBe("thr_dm_fr_peer_1");
        expect(incomingRes.data.skippedStale).toBe(false);

        const dmThread = store.getSnapshot().threads.find((t) => t.id === "thr_dm_fr_peer_1");
        expect(dmThread?.readReceipts?.["fr_peer_1"]?.lastReadMessageId).toBe("msg_dm_2");
        expect(dmThread?.readReceipts?.["fr_peer_1"]?.lastReadAt).toBe(p2pReceiptTs);
        expect(
          receivedEvents.some(
            (e) => e.type === "thread_read_receipt" && e.threadId === "thr_dm_fr_peer_1" && e.receipt.userId === "fr_peer_1",
          ),
        ).toBe(true);

        // Stale timestamp must NOT regress lastReadAt
        const staleRes = await postJson<{ ok: boolean; skippedStale?: boolean }>("/api/p2p/sync/read-receipt", {
          fromNodeId: friendNodeId,
          threadId: "thr_dm_remote_different_id",
          lastReadMessageId: "msg_dm_1",
          lastReadAt: p2pReceiptTs - 10_000,
        });
        expect(staleRes.data.ok).toBe(true);
        expect(staleRes.data.skippedStale).toBe(true);
        expect(store.getSnapshot().threads.find((t) => t.id === "thr_dm_fr_peer_1")?.readReceipts?.["fr_peer_1"]?.lastReadMessageId).toBe("msg_dm_2");

        // Group read receipt from accepted member succeeds
        const sync = getP2pSyncCoordinator(store);
        const grpReceipt = sync.handleIncomingReadReceipt({
          fromNodeId: friendNodeId,
          groupId: "grp_shared_1",
          threadId: "thr_grp_shared_1",
          lastReadMessageId: "msg_grp_1",
          lastReadAt: p2pReceiptTs,
        });
        expect(grpReceipt.ok).toBe(true);
        expect(grpReceipt.threadId).toBe("thr_grp_shared_1");

        // Unknown peer is rejected
        const strangerRes = await postJson<{ ok: boolean; error?: string }>("/api/p2p/sync/read-receipt", {
          fromNodeId: strangerNodeId,
          threadId: "thr_dm_fr_peer_1",
          lastReadAt: p2pReceiptTs,
        });
        expect(strangerRes.status).toBe(400);
        expect(strangerRes.data.ok).toBe(false);
      } finally {
        unsub();
      }

      // 3) Batch forward: separate (chronological order even if messageIds passed reversed)
      const sepRes = await postJson<{
        ok: boolean;
        mode: string;
        count: number;
        messages: Array<{ text: string }>;
      }>("/api/messages/forward", {
        targetThreadId: "thr_grp_shared_1",
        sourceThreadId: "thr_dm_fr_peer_1",
        messageIds: ["msg_dm_2", "msg_dm_1"],
        mode: "separate",
      });
      expect(sepRes.status).toBe(200);
      expect(sepRes.data.ok).toBe(true);
      expect(sepRes.data.mode).toBe("separate");
      expect(sepRes.data.count).toBe(2);
      expect(sepRes.data.messages.map((m) => m.text)).toEqual(["First DM message", "Second DM message"]);

      // 4) Batch forward: merged digest
      const mergedRes = await postJson<{
        ok: boolean;
        mode: string;
        count: number;
        message: { text: string };
      }>("/api/messages/forward", {
        targetThreadId: "thr_grp_shared_1",
        sourceThreadId: "thr_dm_fr_peer_1",
        messageIds: ["msg_dm_2", "msg_dm_1"],
        mode: "merged",
      });
      expect(mergedRes.status).toBe(200);
      expect(mergedRes.data.ok).toBe(true);
      expect(mergedRes.data.mode).toBe("merged");
      expect(mergedRes.data.count).toBe(2);
      expect(mergedRes.data.message.text).toContain("[合并转发 · 2 条消息]");
      const idxFirst = mergedRes.data.message.text.indexOf("First DM message");
      const idxSecond = mergedRes.data.message.text.indexOf("Second DM message");
      expect(idxFirst).toBeGreaterThan(-1);
      expect(idxSecond).toBeGreaterThan(idxFirst);

      // 5) Native CLI read-only enforcement + lean discussion context stripping
      const roArgs = buildCliEngineArgs("claude", "review this idea", { readOnly: true, autoApprove: true });
      const disallowedIdx = roArgs.indexOf("--disallowedTools");
      expect(disallowedIdx).toBeGreaterThan(-1);
      expect(roArgs[disallowedIdx + 1]).toBe("Edit,Write,NotebookEdit,Bash");

      const rwArgs = buildCliEngineArgs("claude", "edit this file", { readOnly: false, autoApprove: true });
      expect(rwArgs).not.toContain("--disallowedTools");

      // Enable read-only discussion mode on grp_shared_1 and verify lean context stripping
      store.mutate("enable_discussion", (snap) => {
        const grp = snap.groups.find((g) => g.id === "grp_shared_1");
        if (grp) {
          grp.discussionState = { enabled: true, style: "free" };
          grp.workflowMode = "parallel";
          grp.requirePlanApproval = true;
        }
      });
      const leanCtx = buildSplitPromptContext(
        store.getSnapshot(),
        "thr_grp_shared_1",
        setup.bot,
        true,
        null,
        store,
      );
      expect(leanCtx.systemPrompt).not.toContain("[3pace Teammate Collaboration & Ephemeral Worker Protocol");
      expect(leanCtx.systemPrompt).not.toContain("[Room Workflow Configuration]");
      expect(leanCtx.systemPrompt).not.toContain("[Plan Approval Gate");
      expect(leanCtx.systemPrompt).not.toContain("[[dispatch:");
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      store.close();
    }
  });
});
