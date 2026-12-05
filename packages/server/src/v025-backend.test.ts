import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { MiniAppItem, ServerEvent } from "@3pace/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildSplitPromptContext } from "./ai/runner.ts";
import { buildCliEngineArgs } from "./ai/stream-exec.ts";
import { extractInvokedSkills, pickRespondingBot, postThreadMessage } from "./chat-engine.ts";
import { ThreePaceStore } from "./db.ts";
import { type RunningThreePaceServer, startThreePaceServer } from "./index.ts";

async function jsonApi<T = Record<string, unknown>>(
  baseUrl: string,
  pathname: string,
  init?: RequestInit,
): Promise<{ status: number; body: T }> {
  const res = await fetch(`${baseUrl}${pathname}`, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      Origin: "http://localhost:15300",
      ...(init?.headers ?? {}),
    },
  });
  const body = (await res.json()) as T;
  return { status: res.status, body };
}

describe("3pace v0.2.5 backend features", () => {
  let tmpDirs: string[] = [];
  let servers: RunningThreePaceServer[] = [];

  beforeEach(() => {
    process.env.THREE_PACE_TEST_MODE = "1";
    process.env.THREE_PACE_DEMO_SEED = "0";
    tmpDirs = [];
    servers = [];
  });

  afterEach(async () => {
    for (const srv of servers) {
      await srv.close();
    }
    for (const dir of tmpDirs) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  async function createServer(tag: string): Promise<RunningThreePaceServer> {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), `3pace-v025-${tag}-`));
    tmpDirs.push(dir);
    const srv = await startThreePaceServer({ port: 0, dataDir: dir });
    servers.push(srv);
    return srv;
  }

  it("1. serves MiniApp SDK, same-origin render, context, state CRUD, SSE broadcast, and P2P state sync", async () => {
    const srvA = await createServer("a");
    const srvB = await createServer("b");
    const now = Date.now();

    srvA.store.mutate("seed_a", (snap) => {
      snap.me.irohNodeId = "iroh://node-owner-a";
      snap.me.name = "Alice";
      snap.friends.push({
        id: "fr_bob",
        name: "Bob",
        note: `peerUrl:${srvB.baseUrl}`,
        avatarUrl: null,
        irohNodeId: "iroh://node-member-b",
        status: "online",
        dmThreadId: "thr_dm_bob",
        addedAt: now,
      });
      snap.projects.push({
        id: "proj_team",
        name: "Team Project",
        description: "Shared team workspace",
        sharedMarkdown: "",
        ownerNodeId: "iroh://node-owner-a",
        memberFriendIds: ["fr_bob"],
        botIds: [],
        contentPolicy: {
          allowMemberDocEdit: true,
          allowMemberSheetWrite: true,
          allowMemberMiniAppWrite: true,
          allowMemberExport: false,
          allowExternalShare: false,
        },
        createdAt: now,
        updatedAt: now,
      });
      snap.miniApps.push({
        id: "app_board",
        name: "Team Board",
        description: "Kanban board",
        kind: "html",
        htmlContent: "<!doctype html><html><head><title>Board</title></head><body><h1>Board</h1></body></html>",
        projectId: "proj_team",
        readDefaultAllow: true,
        writeRequiresConfirmCard: false,
        sessionSignedIn: true,
        updatedAt: now,
      } as MiniAppItem);
    });

    srvB.store.mutate("seed_b", (snap) => {
      snap.me.irohNodeId = "iroh://node-member-b";
      snap.me.name = "Bob";
      snap.friends.push({
        id: "fr_alice",
        name: "Alice",
        note: `peerUrl:${srvA.baseUrl}`,
        avatarUrl: null,
        irohNodeId: "iroh://node-owner-a",
        status: "online",
        dmThreadId: "thr_dm_alice",
        addedAt: now,
      });
      snap.projects.push({
        id: "proj_team",
        name: "Team Project",
        description: "Shared team workspace",
        sharedMarkdown: "",
        ownerNodeId: "iroh://node-owner-a",
        memberFriendIds: ["fr_alice"],
        botIds: [],
        contentPolicy: {
          allowMemberDocEdit: true,
          allowMemberSheetWrite: true,
          allowMemberMiniAppWrite: false,
          allowMemberExport: false,
          allowExternalShare: false,
        },
        createdAt: now,
        updatedAt: now,
      });
      snap.miniApps.push({
        id: "app_board",
        name: "Team Board",
        description: "Kanban board",
        kind: "html",
        htmlContent: "<!doctype html><html><head><title>Board</title></head><body><h1>Board</h1></body></html>",
        projectId: "proj_team",
        readDefaultAllow: true,
        writeRequiresConfirmCard: false,
        sessionSignedIn: true,
        updatedAt: now,
      } as MiniAppItem);
    });

    // SDK JS
    const sdkRes = await fetch(`${srvA.baseUrl}/api/mini-apps/sdk.js`);
    expect(sdkRes.status).toBe(200);
    expect(sdkRes.headers.get("content-type")).toContain("application/javascript");
    const sdkText = await sdkRes.text();
    expect(sdkText).toContain("window");
    expect(sdkText).toContain("ThreePace");
    expect(sdkText).toContain("miniapp_state_updated");

    // Render 200 + injection
    const renderRes = await fetch(`${srvA.baseUrl}/api/mini-apps/app_board/render`);
    expect(renderRes.status).toBe(200);
    expect(renderRes.headers.get("content-type")).toContain("text/html");
    expect(renderRes.headers.get("cache-control")).toBe("no-store");
    const html = await renderRes.text();
    expect(html).toContain('window.__THREEPACE_APP_ID__="app_board"');
    expect(html).toContain('<script src="/api/mini-apps/sdk.js"></script></head>');

    // Render 404
    const render404 = await fetch(`${srvA.baseUrl}/api/mini-apps/does_not_exist/render`);
    expect(render404.status).toBe(404);
    expect(render404.headers.get("content-type")).toContain("text/html");

    // Context on A (owner -> canWrite = true) vs B (member with allowMemberMiniAppWrite = false -> canWrite = false)
    const ctxA = await jsonApi<{ ok: boolean; role: string; canWrite: boolean }>(
      srvA.baseUrl,
      "/api/mini-apps/app_board/context",
    );
    expect(ctxA.status).toBe(200);
    expect(ctxA.body.role).toBe("owner");
    expect(ctxA.body.canWrite).toBe(true);

    const ctxB = await jsonApi<{ ok: boolean; role: string; canWrite: boolean }>(
      srvB.baseUrl,
      "/api/mini-apps/app_board/context",
    );
    expect(ctxB.status).toBe(200);
    expect(ctxB.body.role).toBe("member");
    expect(ctxB.body.canWrite).toBe(false);

    // Member B cannot PATCH state when allowMemberMiniAppWrite is false -> 403
    const deniedPatch = await jsonApi(srvB.baseUrl, "/api/mini-apps/app_board/state", {
      method: "PATCH",
      body: JSON.stringify({ patch: { count: 99 } }),
    });
    expect(deniedPatch.status).toBe(403);

    // Subscribe to events on B to verify P2P sync broadcasts miniapp_state_updated
    const eventsB: ServerEvent[] = [];
    const unsubB = srvB.store.subscribe((evt) => eventsB.push(evt));

    // Owner A writes state -> persisted locally & P2P-synced to B
    const patchA = await jsonApi<{ ok: boolean; stateData: Record<string, unknown>; stateUpdatedAt: number }>(
      srvA.baseUrl,
      "/api/mini-apps/app_board/state",
      {
        method: "PATCH",
        body: JSON.stringify({ patch: { count: 1, title: "Sprint 1" } }),
      },
    );
    expect(patchA.status).toBe(200);
    expect(patchA.body.stateData).toEqual({ count: 1, title: "Sprint 1" });

    // Wait briefly for fire-and-forget P2P push to B
    await new Promise((r) => setTimeout(r, 150));

    const stateB = await jsonApi<{ ok: boolean; stateData: Record<string, unknown>; stateUpdatedAt: number }>(
      srvB.baseUrl,
      "/api/mini-apps/app_board/state",
    );
    expect(stateB.status).toBe(200);
    expect(stateB.body.stateData).toEqual({ count: 1, title: "Sprint 1" });
    expect(
      eventsB.some((e) => (e as unknown as { type: string; appId?: string }).type === "miniapp_state_updated"),
    ).toBe(true);

    // Reject stale update via HTTP sync endpoint
    const staleRes = await jsonApi<{ ok: boolean; skippedStale?: boolean }>(
      srvB.baseUrl,
      "/api/p2p/sync/miniapp-state",
      {
        method: "POST",
        body: JSON.stringify({
          fromNodeId: "iroh://node-owner-a",
          appId: "app_board",
          stateData: { count: 0 },
          stateUpdatedAt: patchA.body.stateUpdatedAt - 5000,
        }),
      },
    );
    expect(staleRes.status).toBe(200);
    expect(staleRes.body.skippedStale).toBe(true);

    // Delete key works on A
    const delA = await jsonApi<{ ok: boolean; stateData: Record<string, unknown> }>(
      srvA.baseUrl,
      "/api/mini-apps/app_board/state",
      {
        method: "PATCH",
        body: JSON.stringify({ deleteKeys: ["title"] }),
      },
    );
    expect(delA.status).toBe(200);
    expect(delA.body.stateData).toEqual({ count: 1 });

    unsubB();
  });

  it("2. includes Team MiniApp SDK guidance in bot system prompt unless read-only discussion", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "3pace-v025-prompt-"));
    tmpDirs.push(dir);
    const store = new ThreePaceStore(dir);
    const now = Date.now();
    store.mutate("seed_discuss_group", (snap) => {
      if (snap.bots.length === 0) {
        snap.bots.push({
          id: "bot_test_1",
          name: "TestBot",
          role: "Assistant",
          engine: "claude",
          model: "claude-opus-4-6",
          systemPrompt: "You are a helpful bot.",
          avatar: "🤖",
          color: "#6366f1",
          status: "online",
          dmThreadId: "thr_dm_bot_test_1",
          autoApprove: true,
          capabilities: [],
          permissions: {
            allowDirectInGroup: "always",
            allowOtherMembersInvoke: true,
            allowCrossProject: true,
            allowPrivateMemoryInGroup: false,
          },
        } as unknown as (typeof snap.bots)[number]);
        snap.threads.push({
          id: "thr_dm_bot_test_1",
          kind: "bot_dm",
          targetId: "bot_test_1",
          title: "TestBot",
          pinned: false,
          hidden: false,
          unreadCount: 0,
          lastMessagePreview: "",
          lastMessageAt: now,
        });
      }
      const botId = snap.bots[0]!.id;
      snap.groups.push({
        id: "grp_disc",
        name: "Discussion",
        threadId: "thr_disc",
        memberBotIds: [botId],
        memberFriendIds: [],
        defaultResponder: { kind: "auto" },
        discussionState: { enabled: true, style: "parallel" },
        createdAt: now,
        updatedAt: now,
      });
      snap.threads.push({
        id: "thr_disc",
        kind: "group",
        targetId: "grp_disc",
        title: "Discussion",
        pinned: false,
        hidden: false,
        unreadCount: 0,
        lastMessagePreview: "",
        lastMessageAt: now,
      });
    });

    const snap = store.getSnapshot();
    const bot = snap.bots[0]!;
    const normalThreadId = snap.threads.find((t) => t.id !== "thr_disc")!.id;

    const normal = buildSplitPromptContext(snap, normalThreadId, bot, false, null, store);
    expect(normal.systemPrompt).toContain("[Team MiniApp Platform — window.ThreePace SDK]");
    expect(normal.systemPrompt).toContain("window.ThreePace");

    const readOnly = buildSplitPromptContext(snap, "thr_disc", bot, true, null, store);
    expect(readOnly.systemPrompt).not.toContain("[Team MiniApp Platform — window.ThreePace SDK]");
  });

  it("3. maps effort levels onto model-native CLI flags", () => {
    const codexMax = buildCliEngineArgs("codex", "hi", { model: "gpt-5.4", effortLevel: "max" });
    expect(codexMax).toContain("model_reasoning_effort=xhigh");

    const codexXhigh = buildCliEngineArgs("codex", "hi", { model: "gpt-5.4", effortLevel: "xhigh" });
    expect(codexXhigh).toContain("model_reasoning_effort=xhigh");

    const claudeXhigh = buildCliEngineArgs("claude", "hi", { model: "claude-opus-4-6", effortLevel: "xhigh" });
    expect(claudeXhigh).toContain("--effort");
    expect(claudeXhigh[claudeXhigh.indexOf("--effort") + 1]).toBe("max");

    const claudeHaiku = buildCliEngineArgs("claude", "hi", { model: "claude-3-5-haiku", effortLevel: "high" });
    expect(claudeHaiku).not.toContain("--effort");

    const geminiMinimal = buildCliEngineArgs("gemini", "hi", { model: "gemini-3-flash", effortLevel: "minimal" });
    expect(geminiMinimal).toContain("--effort");
    expect(geminiMinimal[geminiMinimal.indexOf("--effort") + 1]).toBe("minimal");

    const geminiOff = buildCliEngineArgs("gemini", "hi", { model: "gemini-2.5-flash", effortLevel: "off" });
    expect(geminiOff).toContain("--effort");
    expect(geminiOff[geminiOff.indexOf("--effort") + 1]).toBe("off");
  });

  it("4. enforces mention_only group routing without waking unmentioned bots", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "3pace-v025-routing-"));
    tmpDirs.push(dir);
    const store = new ThreePaceStore(dir);
    const now = Date.now();

    store.mutate("seed_mention_only", (snap) => {
      if (snap.bots.length === 0) {
        snap.bots.push({
          id: "bot_quiet_1",
          name: "QuietBot",
          role: "Assistant",
          engine: "claude",
          model: "claude-opus-4-6",
          systemPrompt: "You are a helpful bot.",
          avatar: "🤖",
          color: "#6366f1",
          status: "online",
          dmThreadId: "thr_dm_bot_quiet_1",
          autoApprove: true,
          capabilities: [],
          permissions: {
            allowDirectInGroup: "always",
            allowOtherMembersInvoke: true,
            allowCrossProject: true,
            allowPrivateMemoryInGroup: false,
          },
        } as unknown as (typeof snap.bots)[number]);
      }
      const bot = snap.bots[0]!;
      snap.groups.push({
        id: "grp_mention_only",
        name: "Quiet Group",
        threadId: "thr_mention_only",
        memberBotIds: [bot.id],
        memberFriendIds: [],
        defaultResponder: { kind: "bot", botId: bot.id },
        recipientRouting: "mention_only",
        createdAt: now,
        updatedAt: now,
      });
      snap.threads.push({
        id: "thr_mention_only",
        kind: "group",
        targetId: "grp_mention_only",
        title: "Quiet Group",
        pinned: false,
        hidden: false,
        unreadCount: 0,
        lastMessagePreview: "",
        lastMessageAt: now,
      });
      snap.messagesByThread["thr_mention_only"] = [
        {
          id: "msg_bot_prev",
          threadId: "thr_mention_only",
          role: "bot",
          senderBotId: bot.id,
          senderName: bot.name,
          kind: "text",
          text: "Previous bot answer",
          createdAt: now - 1000,
        },
      ];
    });

    const snap = store.getSnapshot();
    const bot = snap.bots[0]!;
    // Unmentioned message -> null
    expect(pickRespondingBot(snap, "thr_mention_only", "just chatting with team")).toBeNull();
    // Explicit @mention -> wakes bot
    expect(pickRespondingBot(snap, "thr_mention_only", `@${bot.name} please help`)?.id).toBe(bot.id);
    // Reply to bot -> wakes bot
    expect(
      pickRespondingBot(snap, "thr_mention_only", "follow up", { replyToId: "msg_bot_prev" })?.id,
    ).toBe(bot.id);

    // End-to-end postThreadMessage saves message and wakes 0 bots
    const posted = postThreadMessage(store, "thr_mention_only", { text: "hello humans" });
    expect(posted.ok).toBe(true);
    expect(posted.botMessages).toHaveLength(0);
    expect(store.getSnapshot().messagesByThread["thr_mention_only"]?.some((m) => m.text === "hello humans")).toBe(true);
  });

  it("5. parses /<slug> and /skill:<slug> while protecting built-in slash commands", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "3pace-v025-skills-"));
    tmpDirs.push(dir);
    const store = new ThreePaceStore(dir);
    const now = Date.now();

    store.mutate("seed_skills", (snap) => {
      snap.skills.push(
        {
          id: "sk_code_review",
          slug: "code-review",
          name: "Code Review",
          description: "Review code",
          contentMd: "Check bugs",
          installed: true,
          version: "1.0.0",
          author: "test",
          updatedAt: now,
        },
        {
          id: "sk_plan_collision",
          slug: "plan",
          name: "Custom Plan Skill",
          description: "Collides with /plan",
          contentMd: "Custom plan",
          installed: true,
          version: "1.0.0",
          author: "test",
          updatedAt: now,
        },
      );
    });

    const snap = store.getSnapshot();
    expect(extractInvokedSkills(snap, "/code-review check this PR").skills.map((s) => s.id)).toEqual([
      "sk_code_review",
    ]);
    expect(extractInvokedSkills(snap, "/skill:code-review check this PR").skills.map((s) => s.id)).toEqual([
      "sk_code_review",
    ]);
    // Built-in /plan must NOT be hijacked by a skill named "plan"
    expect(extractInvokedSkills(snap, "/plan build auth").skills).toEqual([]);
    // Explicit /skill:plan DOES invoke it
    expect(extractInvokedSkills(snap, "/skill:plan build auth").skills.map((s) => s.id)).toEqual([
      "sk_plan_collision",
    ]);
  });
});
