import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import type { Bot, ThreadSummary } from "@3pace/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  buildDynamicTurnContext,
  buildSplitPromptContext,
  buildStaticPromptPrefix,
  buildSystemContext,
  buildSystemContextSplit,
} from "../ai/prompt-context.ts";
import { buildNativeCrossModelRelayPrompt } from "../ai/runner.ts";
import { ThreePaceStore } from "../db.ts";
import { createRequestHandler } from "../routes.ts";

describe("W8-A Native Raw Session (Zero System Prompt + 3pace MCP + API)", () => {
  let tmpDir: string;
  let store: ThreePaceStore;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "3pace-w8a-native-"));
    store = new ThreePaceStore(tmpDir);
  });

  afterEach(() => {
    store.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  function seedBotAndThread(opts: {
    threadNativeRaw?: boolean;
    botNativeRaw?: boolean;
  }): { bot: Bot; thread: ThreadSummary } {
    const now = Date.now();
    const botId = `bot_test_${Math.random().toString(36).slice(2, 8)}`;
    const threadId = `thr_test_${Math.random().toString(36).slice(2, 8)}`;
    const bot: Bot = {
      id: botId,
      name: "TestBot",
      title: "Engineer",
      ownerId: "me",
      ownerName: "Owner",
      ownerDeviceName: "Mac",
      dmThreadId: threadId,
      engine: "claude",
      model: "claude-sonnet-4-6",
      memoryGeneral: "SHOULD_NOT_LEAK_GENERAL_MEMORY",
      memoryOwnerPrivate: "SHOULD_NOT_LEAK_PRIVATE_MEMORY",
      systemPrompt: "SHOULD_NOT_LEAK_BOT_PERSONA",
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
      ...(opts.botNativeRaw ? { nativeRawSession: true } : {}),
      createdAt: now,
    };
    const thread: ThreadSummary = {
      id: threadId,
      kind: "bot_dm",
      targetId: botId,
      title: "Test Thread",
      pinned: false,
      hidden: false,
      unreadCount: 0,
      lastMessagePreview: "",
      lastMessageAt: now,
      ...(opts.threadNativeRaw ? { nativeRawSession: true, nativeAttachMcp: true } : {}),
    };
    store.mutate("seed_native_test", (snap) => {
      snap.me.name = "Owner";
      snap.bots.push(bot);
      snap.threads.push(thread);
      snap.messagesByThread[threadId] = [];
    });
    return { bot, thread };
  }

  it("returns strictly empty strings for buildSystemContext & buildSystemContextSplit when thread.nativeRawSession === true", () => {
    const { bot, thread } = seedBotAndThread({ threadNativeRaw: true });
    const snap = store.getSnapshot();

    const sys = buildSystemContext(snap, thread.id, bot, false, null, store, undefined, "Hello native");
    const split = buildSystemContextSplit(snap, thread.id, bot, false, null, store, undefined, "Hello native");
    const split2 = buildSplitPromptContext(snap, thread.id, bot, false, null, store, undefined, "Hello native");
    const staticPrefix = buildStaticPromptPrefix(snap, thread.id, bot, false, store);
    const dynamicCtx = buildDynamicTurnContext(snap, thread.id, bot, false, null, {
      userPrompt: "Hello native",
      store,
    });

    expect(sys).toBe("");
    expect(staticPrefix).toBe("");
    expect(dynamicCtx).toBe("");
    expect(split.systemPrompt).toBe("");
    expect(split.dynamicContext).toBe("");
    expect(split.resumeDynamicContext).toBe("");
    expect(split.autoMatchedSkillIds).toEqual([]);
    expect(split2).toEqual(split);
  });

  it("returns strictly empty strings when bot.nativeRawSession === true", () => {
    const { bot, thread } = seedBotAndThread({ botNativeRaw: true });
    const snap = store.getSnapshot();

    expect(buildSystemContext(snap, thread.id, bot, false, null, store, undefined, "Ping")).toBe("");
    const split = buildSystemContextSplit(snap, thread.id, bot, false, null, store, undefined, "Ping");
    expect(split.systemPrompt).toBe("");
    expect(split.dynamicContext).toBe("");
    expect(split.resumeDynamicContext).toBe("");
  });

  it("still injects normal 3pace system prompt when nativeRawSession is not set", () => {
    const { bot, thread } = seedBotAndThread({ threadNativeRaw: false, botNativeRaw: false });
    const snap = store.getSnapshot();

    const sys = buildSystemContext(snap, thread.id, bot, false, null, store, undefined, "Hello normal");
    expect(sys.length).toBeGreaterThan(0);
    expect(sys).toContain("SHOULD_NOT_LEAK_BOT_PERSONA");
  });

  it("POST /api/threads/native creates a native raw session and PATCH /api/threads/:id/native toggles nativeEphemeral, nativeAttachMcp, and nativeEngine", async () => {
    let port = 0;
    const handler = createRequestHandler(store, () => port);
    const server = http.createServer((req, res) => {
      void handler(req, res);
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    port = (server.address() as AddressInfo).port;
    const baseUrl = `http://127.0.0.1:${port}`;

    try {
      // 1. Create native raw session
      const createRes = await fetch(`${baseUrl}/api/threads/native`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ engine: "claude" }),
      });
      expect(createRes.status).toBe(200);
      const created = (await createRes.json()) as {
        ok: boolean;
        threadId: string;
        botId: string;
        thread: ThreadSummary;
        bot: Bot;
      };
      expect(created.ok).toBe(true);
      expect(created.threadId).toBeTruthy();
      expect(created.botId).toBeTruthy();
      expect(created.thread.nativeRawSession).toBe(true);
      expect(created.thread.nativeAttachMcp).toBe(true);
      expect(created.thread.nativeEphemeral).toBe(false);
      expect(created.thread.nativeEngine).toBe("claude");
      expect(created.bot.nativeRawSession).toBe(true);
      expect(created.bot.nativeAttachMcp).toBe(true);
      expect(created.bot.systemPrompt).toBe("");

      // Verify zero prompt pollution for the created native thread
      const snapAfterCreate = store.getSnapshot();
      const createdBot = snapAfterCreate.bots.find((b) => b.id === created.botId)!;
      expect(buildSystemContext(snapAfterCreate, created.threadId, createdBot, false, null, store)).toBe("");

      // 2. Toggle nativeEphemeral on
      const patchEphemeralOn = await fetch(`${baseUrl}/api/threads/${created.threadId}/native`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ nativeEphemeral: true }),
      });
      expect(patchEphemeralOn.status).toBe(200);
      const patchedOn = (await patchEphemeralOn.json()) as {
        ok: boolean;
        thread: ThreadSummary;
        bot: Bot;
      };
      expect(patchedOn.ok).toBe(true);
      expect(patchedOn.thread.nativeEphemeral).toBe(true);
      expect(patchedOn.bot.nativeEphemeral).toBe(true);

      // 3. Toggle nativeEphemeral off, detach MCP, and switch engine to codex
      const patchCombo = await fetch(`${baseUrl}/api/threads/${created.threadId}/native`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          nativeEphemeral: false,
          nativeAttachMcp: false,
          nativeEngine: "codex",
        }),
      });
      expect(patchCombo.status).toBe(200);
      const patchedCombo = (await patchCombo.json()) as {
        ok: boolean;
        thread: ThreadSummary;
        bot: Bot;
      };
      expect(patchedCombo.ok).toBe(true);
      expect(patchedCombo.thread.nativeEphemeral).toBe(false);
      expect(patchedCombo.thread.nativeAttachMcp).toBe(false);
      expect(patchedCombo.thread.nativeEngine).toBe("codex");
      expect(patchedCombo.bot.engine).toBe("codex");
      expect(patchedCombo.bot.nativeEngine).toBe("codex");
      expect(patchedCombo.bot.nativeAttachMcp).toBe(false);

      // 4. Invalid engine rejected with 400
      const badEngineRes = await fetch(`${baseUrl}/api/threads/${created.threadId}/native`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ nativeEngine: "unknown_engine" }),
      });
      expect(badEngineRes.status).toBe(400);

      // 5. Missing thread returns 404
      const missingRes = await fetch(`${baseUrl}/api/threads/thread_does_not_exist/native`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ nativeEphemeral: true }),
      });
      expect(missingRes.status).toBe(404);
    } finally {
      handler.closeWs();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("buildNativeCrossModelRelayPrompt preserves prior User/Assistant turns cleanly with ZERO 3pace system instructions", () => {
    // 1. Empty history returns current prompt untouched
    expect(buildNativeCrossModelRelayPrompt([], "What is 2 + 2?")).toBe("What is 2 + 2?");
    expect(
      buildNativeCrossModelRelayPrompt(
        [
          { id: "m0", role: "system", kind: "system", text: "System notice" },
          { id: "m1", role: "bot", text: "   " },
        ],
        "Start fresh",
      ),
    ).toBe("Start fresh");

    // 2. Multi-turn history relayed cleanly as pure User / Assistant transcript
    const relayed = buildNativeCrossModelRelayPrompt(
      [
        { id: "m_sys", role: "system", kind: "system", text: "Internal system event" },
        { id: "m_u1", role: "user", text: "Let's design a tiny LRU cache in TypeScript." },
        { id: "m_b1", role: "bot", text: "We can use Map insertion order for O(1) get and set." },
        { id: "m_u2", role: "user", text: "Now add TTL support." },
        { id: "m_b2", role: "bot", text: "Store `{ value, expiresAt }` and evict lazily on get." },
        { id: "m_cur_u", role: "user", text: "Write unit tests for expiration." },
        { id: "m_cur_b", role: "bot", text: "" },
      ],
      "Write unit tests for expiration.",
      { excludeMessageIds: ["m_cur_u", "m_cur_b"] },
    );

    expect(relayed).toBe(
      [
        "User: Let's design a tiny LRU cache in TypeScript.",
        "Assistant: We can use Map insertion order for O(1) get and set.",
        "User: Now add TTL support.",
        "Assistant: Store `{ value, expiresAt }` and evict lazily on get.",
        "User: Write unit tests for expiration.",
      ].join("\n\n"),
    );

    // Strictly ZERO 3pace system instructions, persona, or rules
    expect(relayed).not.toMatch(/3pace|system prompt|persona|rules|handbook|Internal system event/i);
  });

  it("buildNativeCrossModelRelayPrompt keeps the most recent turns within maxMessages and maxChars budgets", () => {
    const history = [
      { id: "u1", role: "user" as const, text: "First old question" },
      { id: "b1", role: "bot" as const, text: "First old answer" },
      { id: "u2", role: "user" as const, text: "Second recent question" },
      { id: "b2", role: "bot" as const, text: "Second recent answer" },
    ];

    const limited = buildNativeCrossModelRelayPrompt(history, "Latest follow-up", {
      maxMessages: 2,
    });
    expect(limited).toBe(
      [
        "User: Second recent question",
        "Assistant: Second recent answer",
        "User: Latest follow-up",
      ].join("\n\n"),
    );
    expect(limited).not.toContain("First old question");
  });
});
