import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import type { Bot, TaskLineItem } from "@3pace/shared";
import { afterEach, describe, expect, it } from "vitest";
import { startThreePaceServer, type RunningThreePaceServer } from "../index.ts";
import {
  buildLiveEmailCapabilityDirective,
  buildSplitPromptContext,
  detectCodexEarlyExit,
  isShortUserInputQuestion,
  resolveLocalServerPort,
} from "../ai/runner.ts";
import {
  clearComposioEmailConnectedCache,
  hasConnectedComposioEmailSync,
  writeComposioConfig,
} from "../runtime/composio.ts";
import { loadRemoteAccessConfig, saveRemoteAccessConfig } from "../runtime/remote-access.ts";

const servers: RunningThreePaceServer[] = [];
const httpStubs: http.Server[] = [];
const tempDirs: string[] = [];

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

describe("v0.7.1: Live email search on localhost, agy email capability directive, and tightened Codex watchdog", () => {
  it("1. POST /api/emails/search allows localhost loopback without Bearer token even when requireLanAuth is true", async () => {
    process.env.THREE_PACE_TEST_MODE = "1";
    process.env.THREE_PACE_DEMO_SEED = "0";
    const dataDir = makeTempDir("3pace-v071-email-api-");

    // Enable strict LAN auth with a pairToken to confirm loopback 127.0.0.1 is still allowed cleanly
    const baseRemoteCfg = loadRemoteAccessConfig(dataDir);
    saveRemoteAccessConfig(
      {
        ...baseRemoteCfg,
        pairToken: "strict-secret-pair-token-v071",
        requireLanAuth: true,
      },
      dataDir,
    );

    const srv = await startThreePaceServer({ host: "127.0.0.1", port: 0, dataDir });
    servers.push(srv);

    // Case A: Without Composio connected -> returns 400 (NOT 401)
    const noEmailRes = await fetch(`${srv.baseUrl}/api/emails/search`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ query: "invoice", maxResults: 5 }),
    });
    expect(noEmailRes.status).toBe(400);
    const noEmailJson = (await noEmailRes.json()) as { ok: boolean; error: string };
    expect(noEmailJson.ok).toBe(false);
    expect(noEmailJson.error).toContain("未连接邮箱账号");

    // Case B: With mock Composio server & connected Gmail -> returns 200 with messages
    const stub = await startStubServer((req, res) => {
      const url = new URL(req.url || "/", "http://127.0.0.1");
      res.setHeader("Content-Type", "application/json");
      if (url.pathname.endsWith("/tool_router/session/sess_v071")) {
        res.end(JSON.stringify({ session_id: "sess_v071", mcp: { url: "https://backend.composio.dev/mcp/v071" } }));
        return;
      }
      if (url.pathname.includes("/connected_accounts")) {
        res.end(
          JSON.stringify({
            items: [
              {
                id: "ca_gmail_1",
                status: "ACTIVE",
                user_id: "3pace_test_user",
                toolkit: { slug: "gmail" },
              },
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
        res.end(
          JSON.stringify({
            successful: true,
            data: {
              messages: [
                {
                  messageId: "msg_gmail_001",
                  threadId: "thr_gmail_001",
                  sender: "alice@example.com",
                  to: "me@example.com",
                  subject: "Q4 Invoice Follow-up",
                  messageTimestamp: "2026-12-09T10:00:00Z",
                  messageText: "Hi, please see the attached Q4 invoice.",
                },
              ],
            },
          }),
        );
        return;
      }
      res.statusCode = 404;
      res.end(JSON.stringify({ error: `Unhandled stub path: ${url.pathname}` }));
    });

    process.env.THREE_PACE_COMPOSIO_API = `${stub.baseUrl}/api/v3.1`;
    writeComposioConfig(dataDir, {
      apiKey: "cmp_test_key_v071",
      userId: "3pace_test_user",
      sessionId: "sess_v071",
      mcpUrl: "https://backend.composio.dev/mcp/v071",
      accountSlots: [
        {
          id: "slot_gmail_1",
          appSlug: "gmail",
          label: "Work Gmail",
          userId: "3pace_test_user",
          connectedAccountId: "ca_gmail_1",
          status: "connected",
          connectedAt: Date.now(),
        },
      ],
    });

    const okRes = await fetch(`${srv.baseUrl}/api/emails/search`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ query: "invoice", maxResults: 5 }),
    });
    expect(okRes.status).toBe(200);
    const okJson = (await okRes.json()) as {
      ok: boolean;
      provider: string;
      query: string;
      messages: Array<{ id: string; from: string; subject: string; body: string }>;
    };
    expect(okJson.ok).toBe(true);
    expect(okJson.provider).toBe("composio:gmail");
    expect(okJson.query).toBe("invoice");
    expect(okJson.messages).toHaveLength(1);
    expect(okJson.messages[0]?.subject).toBe("Q4 Invoice Follow-up");
    expect(okJson.messages[0]?.from).toBe("alice@example.com");
  });

  it("2. buildLiveEmailCapabilityDirective & buildSplitPromptContext inject live email curl directive for agy bots when Gmail/Outlook is connected", async () => {
    process.env.THREE_PACE_TEST_MODE = "1";
    process.env.THREE_PACE_DEMO_SEED = "0";
    const dataDir = makeTempDir("3pace-v071-email-prompt-");
    const srv = await startThreePaceServer({ host: "127.0.0.1", port: 0, dataDir });
    servers.push(srv);

    // Port resolution: explicit -> THREEPACE_SERVER_URL -> PORT -> 19300
    expect(resolveLocalServerPort(19888)).toBe(19888);
    expect(resolveLocalServerPort()).toBe(srv.port);
    delete process.env.THREEPACE_SERVER_URL;
    process.env.PORT = "19455";
    expect(resolveLocalServerPort()).toBe(19455);
    delete process.env.PORT;
    expect(resolveLocalServerPort()).toBe(19300);

    const directive = buildLiveEmailCapabilityDirective(19300);
    expect(directive).toContain("[3pace 实时邮箱读取已就绪]");
    expect(directive).toContain("http://127.0.0.1:19300/api/emails/search");
    expect(directive).toContain("严禁声称“没有挂载 Gmail/Composio 工具”");

    const snap = srv.store.getSnapshot();
    const celineBot: Bot = {
      ...snap.bots[0]!,
      id: "bot_celine_agy",
      name: "Celine",
      title: "Personal Assistant",
      engine: "antigravity",
      model: "Gemini 4 Hydrogen",
      systemPrompt: "You are Celine, personal assistant.",
      dmThreadId: "thr_celine_dm",
      busy: false,
    };

    // Disconnected -> directive NOT injected
    expect(hasConnectedComposioEmailSync(srv.store)).toBe(false);
    const beforeCtx = buildSplitPromptContext(snap, "thr_celine_dm", celineBot, false, null, srv.store);
    expect(beforeCtx.systemPrompt).not.toContain("[3pace 实时邮箱读取已就绪]");

    // Connect Gmail slot in composio.json -> directive IS injected with resolved port
    writeComposioConfig(dataDir, {
      apiKey: "cmp_key",
      userId: "3pace_u1",
      accountSlots: [
        {
          id: "slot_gmail_main",
          appSlug: "gmail",
          label: "Main",
          userId: "3pace_u1",
          connectedAccountId: "ca_1",
          status: "connected",
          connectedAt: Date.now(),
        },
      ],
    });
    expect(hasConnectedComposioEmailSync(srv.store)).toBe(true);
    const afterCtx = buildSplitPromptContext(snap, "thr_celine_dm", celineBot, false, null, srv.store, undefined, "查一下最新邮件", {
      serverPort: 19300,
    });
    expect(afterCtx.systemPrompt).toContain("[3pace 实时邮箱读取已就绪]");
    expect(afterCtx.systemPrompt).toContain("http://127.0.0.1:19300/api/emails/search");
  });

  it("3. detectCodexEarlyExit does NOT fire in effectiveReadOnly mode or on short user-input questions, while still catching genuine early exits", () => {
    const now = Date.now();
    const pendingTaskLine: TaskLineItem = {
      id: "tl_codex_v071",
      threadId: "thr_codex_v071",
      title: "Refactor auth",
      leadBotId: "bot_codex",
      status: "running",
      steps: [
        { id: "sync_step_1", title: "Inspect auth", status: "done" },
        { id: "sync_step_2", title: "Edit routes", status: "pending" },
      ],
      subagents: [],
      createdAt: now,
      updatedAt: now,
    };

    // (a) effectiveReadOnly === true MUST NEVER trigger auto-continue
    expect(
      detectCodexEarlyExit({
        finalText: "我已经完成了第一部分的分析，要不要我继续完成剩下的修改？",
        taskLine: pendingTaskLine,
        verifyOnComplete: true,
        effectiveReadOnly: true,
      }),
    ).toEqual({ shouldContinue: false, reason: null });

    // (b) Short questions / confirmations asking the user for input MUST NOT trigger auto-continue
    expect(isShortUserInputQuestion("请确认一下：你需要改 A 方案还是 B 方案？")).toBe(true);
    expect(isShortUserInputQuestion("Which branch should I target for this change?")).toBe(true);
    expect(isShortUserInputQuestion("请问目标环境是 staging 还是 production？")).toBe(true);

    expect(
      detectCodexEarlyExit({
        finalText: "请确认一下：你需要改 A 方案还是 B 方案？",
        taskLine: pendingTaskLine,
        verifyOnComplete: true,
        effectiveReadOnly: false,
      }),
    ).toEqual({ shouldContinue: false, reason: null });

    expect(
      detectCodexEarlyExit({
        finalText: "Could you confirm which API account I should use before I proceed?",
        verifyOnComplete: true,
        effectiveReadOnly: false,
      }),
    ).toEqual({ shouldContinue: false, reason: null });

    // (c) Genuine lazy early-exit handoffs & unverified completions STILL trigger in worker write mode
    expect(isShortUserInputQuestion("我已经完成了第一部分的修改，要不要我继续完成剩下的测试？")).toBe(false);
    expect(
      detectCodexEarlyExit({
        finalText: "我已经完成了第一部分的修改，要不要我继续完成剩下的测试？",
        effectiveReadOnly: false,
      }),
    ).toEqual({ shouldContinue: true, reason: "early_exit_phrasing" });

    expect(
      detectCodexEarlyExit({
        finalText: "All code changes are complete.",
        verifyOnComplete: true,
        toolCalls: [{ id: "tc_1", name: "edit_file", summary: "Edited routes.ts", status: "done", startedAt: now }],
        effectiveReadOnly: false,
      }),
    ).toEqual({ shouldContinue: true, reason: "missing_verification" });
  });
});
