import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import type { AppBootstrapSnapshot, Bot, Message, TaskLineItem } from "@3pace/shared";
import { afterEach, describe, expect, it } from "vitest";
import { startThreePaceServer, type RunningThreePaceServer } from "../index.ts";
import {
  ensureLiveTaskCardForP2pInDraft,
  setCliSessionSlot,
  shouldInjectEmailDirectiveOnResume,
  startThreadAiRun,
} from "../ai/runner.ts";
import {
  clearComposioEmailConnectedCache,
  writeComposioConfig,
} from "../runtime/composio.ts";
import {
  compileAndDispatchWorkflow,
  normalizeProposedWorkflowSpec,
} from "../runtime/workflow-compiler.ts";

const servers: RunningThreePaceServer[] = [];
const httpStubs: http.Server[] = [];
const tempDirs: string[] = [];

function makeTestBot(overrides: Partial<Bot> & { id: string; name: string; dmThreadId: string }): Bot {
  return {
    title: "Engineer",
    ownerId: "user_me",
    ownerName: "Jasper",
    ownerDeviceName: "Mac",
    engine: "claude",
    model: "claude-sonnet-4-6",
    memoryGeneral: "",
    memoryOwnerPrivate: "",
    systemPrompt: "Test bot",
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
    createdAt: Date.now(),
    ...overrides,
  };
}

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

async function startStubServer(
  handler: (req: http.IncomingMessage, res: http.ServerResponse) => void,
): Promise<{ server: http.Server; baseUrl: string }> {
  const server = http.createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  httpStubs.push(server);
  const addr = server.address();
  const port = typeof addr === "object" && addr ? addr.port : 0;
  return { server, baseUrl: `http://127.0.0.1:${port}` };
}

async function waitForCondition(
  predicate: () => boolean,
  timeoutMs = 5_000,
  intervalMs = 25,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  throw new Error(`Condition not met within ${timeoutMs}ms`);
}

afterEach(async () => {
  delete process.env.THREE_PACE_COMPOSIO_API;
  delete process.env.THREEPACE_SERVER_URL;
  delete process.env.PORT;
  clearComposioEmailConnectedCache();
  while (servers.length > 0) {
    const srv = servers.pop()!;
    await srv.close().catch(() => {});
  }
  while (httpStubs.length > 0) {
    const stub = httpStubs.pop()!;
    await new Promise<void>((resolve) => stub.close(() => resolve()));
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

describe("v0.7.2: P2P single hot bubble, multi-account email search + resume directive, and multi-wave workflows", () => {
  it("1. ensureLiveTaskCardForP2pInDraft upgrades active streaming bot message in-place in P2P threads (no duplicate task_card)", async () => {
    process.env.THREE_PACE_TEST_MODE = "1";
    process.env.THREE_PACE_DEMO_SEED = "0";
    const dataDir = makeTempDir("3pace-v072-p2p-bubble-");
    const srv = await startThreePaceServer({ host: "127.0.0.1", port: 0, dataDir });
    servers.push(srv);

    const snap = structuredClone(srv.store.getSnapshot()) as AppBootstrapSnapshot;
    const now = Date.now();
    const p2pThreadId = "thr_p2p_shared_v072";
    const bot = makeTestBot({
      id: "bot_p2p_lead_v072",
      name: "LeadBot",
      title: "Engineer",
      engine: "claude",
      model: "claude-sonnet-4-6",
      systemPrompt: "Lead engineer",
      dmThreadId: "thr_bot_dm_v072",
      createdAt: now,
    });
    snap.bots.push(bot);

    // Mark thread as a P2P shared room (group with memberFriendIds)
    snap.threads.push({
      id: p2pThreadId,
      kind: "group",
      targetId: "grp_p2p_v072",
      title: "P2P Shared Room",
      unreadCount: 0,
      pinned: false,
      hidden: false,
      lastMessagePreview: "",
      lastMessageAt: now,
    });
    snap.groups.push({
      id: "grp_p2p_v072",
      name: "P2P Shared Room",
      threadId: p2pThreadId,
      memberBotIds: [bot.id],
      memberFriendIds: ["friend_peer_remote_1"],
      defaultResponder: { kind: "bot", botId: bot.id },
      createdAt: now,
    });

    const streamingMsg: Message & { streaming?: boolean } = {
      id: "msg_streaming_p2p_1",
      threadId: p2pThreadId,
      role: "bot",
      senderBotId: bot.id,
      senderName: bot.name,
      kind: "text",
      text: "",
      streaming: true,
      createdAt: now,
    };
    snap.messagesByThread[p2pThreadId] = [streamingMsg];

    const tl: TaskLineItem = {
      id: "tl_p2p_single_1",
      threadId: p2pThreadId,
      title: "Investigate P2P sync",
      leadBotId: bot.id,
      status: "running",
      steps: [{ id: "sync_step_1", title: "Inspect logs", status: "running" }],
      subagents: [],
      createdAt: now,
      updatedAt: now,
    };

    const attached = ensureLiveTaskCardForP2pInDraft(snap, p2pThreadId, tl, bot.id, now);
    expect(attached).toBe(true);

    // Must upgrade the active streaming message in-place — NO second task_card bubble!
    const msgs = snap.messagesByThread[p2pThreadId]!;
    expect(msgs).toHaveLength(1);
    expect(msgs[0]?.id).toBe("msg_streaming_p2p_1");
    expect(msgs[0]?.liveTaskCard?.taskLineId).toBe("tl_p2p_single_1");
    expect(tl.cardMessageId).toBe("msg_streaming_p2p_1");
  });

  it("2. POST /api/emails/search queries all connected Gmail accounts, unwraps nested data.data.messages, and deduplicates by id", async () => {
    process.env.THREE_PACE_TEST_MODE = "1";
    process.env.THREE_PACE_DEMO_SEED = "0";
    const dataDir = makeTempDir("3pace-v072-email-multi-");
    const srv = await startThreePaceServer({ host: "127.0.0.1", port: 0, dataDir });
    servers.push(srv);

    const seenAccountCalls: string[] = [];
    const stub = await startStubServer((req, res) => {
      const url = new URL(req.url || "/", "http://127.0.0.1");
      res.setHeader("Content-Type", "application/json");
      if (url.pathname.endsWith("/tool_router/session/sess_v072")) {
        res.end(JSON.stringify({ session_id: "sess_v072", mcp: { url: "https://backend.composio.dev/mcp/v072" } }));
        return;
      }
      if (url.pathname.includes("/connected_accounts")) {
        res.end(
          JSON.stringify({
            items: [
              { id: "ca_gmail_work", status: "ACTIVE", user_id: "3pace_u_work", toolkit: { slug: "gmail" } },
              { id: "ca_gmail_personal", status: "ACTIVE", user_id: "3pace_u_personal", toolkit: { slug: "gmail" } },
            ],
          }),
        );
        return;
      }
      if (url.pathname.includes("/toolkits")) {
        res.end(JSON.stringify({ items: [{ slug: "gmail", name: "Gmail", is_connected: true }] }));
        return;
      }
      if (url.pathname.includes("/tools/execute/GMAIL_FETCH_EMAILS")) {
        let rawBody = "";
        req.on("data", (chunk) => {
          rawBody += String(chunk);
        });
        req.on("end", () => {
          const parsed = JSON.parse(rawBody || "{}") as { connected_account_id?: string };
          const accId = parsed.connected_account_id || "";
          seenAccountCalls.push(accId);
          if (accId === "ca_gmail_work") {
            // Double-nested data.data.messages payload
            res.end(
              JSON.stringify({
                successful: true,
                data: {
                  data: {
                    messages: [
                      {
                        messageId: "msg_shared_dup",
                        threadId: "thr_1",
                        sender: "ceo@company.com",
                        to: "work@company.com",
                        subject: "Board Deck Update",
                        messageTimestamp: "2026-12-09T11:00:00Z",
                        snippet: "Updated slides attached",
                        messageText: "Please review the Q4 board deck.",
                      },
                    ],
                  },
                },
              }),
            );
            return;
          }
          // Second account returns MCP-style result.content[0].text JSON + duplicate id
          res.end(
            JSON.stringify({
              successful: true,
              result: {
                content: [
                  {
                    type: "text",
                    text: JSON.stringify({
                      messages: [
                        {
                          messageId: "msg_shared_dup",
                          threadId: "thr_1",
                          sender: "ceo@company.com",
                          subject: "Board Deck Update",
                          messageText: "Duplicate copy",
                        },
                        {
                          messageId: "msg_personal_2",
                          threadId: "thr_2",
                          sender: "flight@airline.com",
                          to: "me@gmail.com",
                          subject: "Flight Confirmation",
                          messageTimestamp: "2026-12-09T12:00:00Z",
                          preview: { body: "Boarding pass ready" },
                          messageText: "Your flight departs tomorrow at 09:00.",
                        },
                      ],
                    }),
                  },
                ],
              },
            }),
          );
        });
        return;
      }
      res.statusCode = 404;
      res.end(JSON.stringify({ error: `Unhandled: ${url.pathname}` }));
    });

    process.env.THREE_PACE_COMPOSIO_API = `${stub.baseUrl}/api/v3.1`;
    writeComposioConfig(dataDir, {
      apiKey: "cmp_key_v072",
      userId: "3pace_u_work",
      sessionId: "sess_v072",
      mcpUrl: "https://backend.composio.dev/mcp/v072",
      accountSlots: [
        {
          id: "slot_work",
          appSlug: "gmail",
          label: "work@company.com",
          userId: "3pace_u_work",
          connectedAccountId: "ca_gmail_work",
          status: "connected",
          connectedAt: Date.now(),
        },
        {
          id: "slot_personal",
          appSlug: "gmail",
          label: "me@gmail.com",
          userId: "3pace_u_personal",
          connectedAccountId: "ca_gmail_personal",
          status: "connected",
          connectedAt: Date.now(),
        },
      ],
    });

    const res = await fetch(`${srv.baseUrl}/api/emails/search`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ query: "", maxResults: 10 }),
    });
    expect(res.status).toBe(200);
    const json = (await res.json()) as {
      ok: boolean;
      messages: Array<{ id: string; from: string; subject: string; body: string; accountLabel: string }>;
    };
    expect(json.ok).toBe(true);
    expect(seenAccountCalls).toEqual(expect.arrayContaining(["ca_gmail_work", "ca_gmail_personal"]));
    expect(json.messages).toHaveLength(2);
    expect(json.messages.map((m) => m.id)).toEqual(["msg_shared_dup", "msg_personal_2"]);
    expect(json.messages[0]?.accountLabel).toBe("work@company.com");
    expect(json.messages[1]?.accountLabel).toBe("me@gmail.com");
    expect(json.messages[1]?.subject).toBe("Flight Confirmation");
  });

  it("3. Resumed antigravity assistant turns still receive live email capability directive in per-turn userPrompt", async () => {
    process.env.THREE_PACE_TEST_MODE = "1";
    process.env.THREE_PACE_DEMO_SEED = "0";
    const dataDir = makeTempDir("3pace-v072-resume-email-");
    const srv = await startThreePaceServer({ host: "127.0.0.1", port: 0, dataDir });
    servers.push(srv);

    expect(shouldInjectEmailDirectiveOnResume("现在再看看")).toBe(true);
    expect(shouldInjectEmailDirectiveOnResume("查一下 Gmail 回复")).toBe(true);
    expect(shouldInjectEmailDirectiveOnResume("帮我写个冒泡排序", [])).toBe(false);

    // Connect Gmail in composio.json
    writeComposioConfig(dataDir, {
      apiKey: "cmp_key_resume",
      userId: "3pace_u1",
      accountSlots: [
        {
          id: "slot_gmail_resume",
          appSlug: "gmail",
          label: "Main Gmail",
          userId: "3pace_u1",
          connectedAccountId: "ca_resume_1",
          status: "connected",
          connectedAt: Date.now(),
        },
      ],
    });

    const threadId = "thr_celine_resume_v072";
    const now = Date.now();
    const celineBot = makeTestBot({
      id: "bot_celine_resume",
      name: "Celine",
      title: "Personal Assistant",
      engine: "antigravity",
      model: "Gemini 4 Hydrogen",
      systemPrompt: "You are Celine.",
      dmThreadId: threadId,
      createdAt: now,
    });
    srv.store.mutate("seed_celine_resume_test", (draft) => {
      draft.bots.push(celineBot);
      draft.me.assistantBotId = celineBot.id;
      draft.threads.push({
        id: threadId,
        kind: "bot_dm",
        targetId: celineBot.id,
        title: "Celine",
        unreadCount: 0,
        pinned: false,
        hidden: false,
        lastMessagePreview: "",
        lastMessageAt: now,
      });
      draft.messagesByThread[threadId] = [];
    });

    // Simulate an existing CLI session so this turn is a --resume turn!
    setCliSessionSlot(dataDir, threadId, celineBot.id, "antigravity", "sess_agy_resume_123", undefined, "default_antigravity");

    let capturedUserPrompt = "";
    const userMsg: Message = {
      id: "msg_user_resume_1",
      threadId,
      role: "user",
      senderName: "Jasper",
      kind: "text",
      text: "现在再看看",
      createdAt: now,
    };

    startThreadAiRun(srv.store, {
      threadId,
      bot: celineBot,
      userMsg,
      promptText: "现在再看看",
      isGroup: false,
      customRunner: async (ctx) => {
        capturedUserPrompt = ctx.userPrompt;
        return "我查了邮箱，目前有 1 封新回复。";
      },
    });

    await waitForCondition(() => capturedUserPrompt.length > 0);
    expect(capturedUserPrompt).toContain("现在再看看");
    expect(capturedUserPrompt).toContain("[3pace 实时邮箱读取已就绪]");
    expect(capturedUserPrompt).toContain("/api/emails/search");
  });

  it("4. compileAndDispatchWorkflow flattens multi-wave specs into ONE unified LiveTaskCard and executes waves sequentially", async () => {
    process.env.THREE_PACE_TEST_MODE = "1";
    process.env.THREE_PACE_DEMO_SEED = "0";
    const dataDir = makeTempDir("3pace-v072-multi-wave-");
    const srv = await startThreePaceServer({ host: "127.0.0.1", port: 0, dataDir });
    servers.push(srv);

    const now = Date.now();
    const threadId = "thr_wave_test_v072";
    const bot = makeTestBot({
      id: "bot_wave_lead_v072",
      name: "WaveLead",
      title: "Architect",
      engine: "claude",
      model: "claude-sonnet-4-6",
      systemPrompt: "Lead architect",
      dmThreadId: threadId,
      createdAt: now,
    });
    srv.store.mutate("seed_wave_test_bot", (draft) => {
      draft.bots.push(bot);
      draft.threads.push({
        id: threadId,
        kind: "bot_dm",
        targetId: bot.id,
        title: "WaveLead",
        unreadCount: 0,
        pinned: false,
        hidden: false,
        lastMessagePreview: "",
        lastMessageAt: now,
      });
      draft.messagesByThread[threadId] = [];
    });

    // Verify normalization & backward compatibility
    const normSingle = normalizeProposedWorkflowSpec({
      title: "Legacy Single Wave",
      mode: "parallel",
      steps: [{ title: "Step A", instruction: "Do A" }],
    });
    expect(normSingle.ok).toBe(true);
    if (normSingle.ok) {
      expect(normSingle.waves).toBeUndefined();
      expect(normSingle.spec.steps).toHaveLength(1);
    }

    const executionLog: string[] = [];
    let leadSummaryCalled = false;

    const res = compileAndDispatchWorkflow(srv.store, {
      threadId,
      botId: bot.id,
      forceExecute: true,
      triggerAsync: true,
      spec: {
        title: "Full Release Pipeline",
        summary: "3-wave release workflow",
        waves: [
          {
            name: "Research",
            mode: "parallel",
            workers: [
              { role: "API Auditor", title: "Audit API", task: "Inspect server routes" },
              { role: "UI Auditor", title: "Audit UI", task: "Inspect components" },
            ],
          },
          {
            name: "Implementation",
            mode: "sequential",
            steps: [
              { role: "Backend Dev", title: "Patch Server", instruction: "Update server routes" },
              { role: "Test Engineer", title: "Run Tests", instruction: "Run vitest suite" },
            ],
          },
          {
            name: "Final QA",
            mode: "parallel",
            workers: [{ role: "QA Lead", title: "Sign Off", task: "Verify release checklist" }],
          },
        ],
      },
      customWorkerRunner: async (ctx) => {
        executionLog.push(`start:${ctx.role}`);
        await new Promise((r) => setTimeout(r, 15));
        executionLog.push(`end:${ctx.role}`);
        return `Done ${ctx.role}`;
      },
      leadCustomRunner: async () => {
        leadSummaryCalled = true;
        return "All 3 waves completed cleanly.";
      },
    });

    expect(res.ok).toBe(true);
    expect(res.liveTaskCard?.steps?.map((s) => s.title)).toEqual([
      "[Wave 1 · Research] Audit API",
      "[Wave 1 · Research] Audit UI",
      "[Wave 2 · Implementation] Patch Server",
      "[Wave 2 · Implementation] Run Tests",
      "[Wave 3 · Final QA] Sign Off",
    ]);

    await waitForCondition(() => leadSummaryCalled, 8_000);

    // Must remain ONE single task_card bubble in the thread
    const finalMsgs = srv.store.getSnapshot().messagesByThread[threadId] ?? [];
    const taskCards = finalMsgs.filter((m) => m.liveTaskCard?.taskLineId === res.taskLineId);
    expect(taskCards).toHaveLength(1);

    // Verify strict wave ordering:
    // Wave 1 (both API Auditor & UI Auditor) finished before Wave 2 Backend Dev started
    const wave1EndIdx = Math.max(
      executionLog.indexOf("end:API Auditor"),
      executionLog.indexOf("end:UI Auditor"),
    );
    const wave2Step1StartIdx = executionLog.indexOf("start:Backend Dev");
    const wave2Step1EndIdx = executionLog.indexOf("end:Backend Dev");
    const wave2Step2StartIdx = executionLog.indexOf("start:Test Engineer");
    const wave2Step2EndIdx = executionLog.indexOf("end:Test Engineer");
    const wave3StartIdx = executionLog.indexOf("start:QA Lead");

    expect(wave1EndIdx).toBeGreaterThan(-1);
    expect(wave2Step1StartIdx).toBeGreaterThan(wave1EndIdx);
    // Wave 2 is sequential: Test Engineer starts only after Backend Dev ends
    expect(wave2Step2StartIdx).toBeGreaterThan(wave2Step1EndIdx);
    // Wave 3 starts only after Wave 2 ends
    expect(wave3StartIdx).toBeGreaterThan(wave2Step2EndIdx);

    // All 5 flattened steps should be marked done in the unified card
    const finalTl = (srv.store.getSnapshot().taskLines ?? []).find((t) => t.id === res.taskLineId);
    expect(finalTl?.liveTaskCard?.steps?.every((s) => s.status === "done")).toBe(true);
  });
});
