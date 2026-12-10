import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Bot, InboxItem, Message } from "@3pace/shared";
import { afterEach, describe, expect, it } from "vitest";
import {
  buildDynamicTurnContext,
  getModelContextWindowTokens,
  shouldAutoCompactContext,
} from "../ai/runner.ts";
import {
  saveModelLabRun,
  type ModelLabArenaRunRecord,
  type ModelLabLeaderboardResponse,
} from "../ai/model-lab-arena.ts";
import {
  CONTEXT_COMPACT_DIVIDER_TEXT,
  clearOrCompactThread,
  enqueueBotTurn,
} from "../chat-engine.ts";
import { startThreePaceServer, type RunningThreePaceServer } from "../index.ts";
import {
  createScriptRoutine,
  runScriptRoutine,
} from "../runtime/script-routines.ts";
import {
  runAssistantHeartbeatOnce,
  saveAssistantHeartbeatConfig,
} from "../runtime/assistant-heartbeat.ts";
import { writeComposioConfig } from "../runtime/composio.ts";
import { gmailQueryAware } from "./gmail-mock-query.ts";

const servers: RunningThreePaceServer[] = [];
const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

async function startIsolatedServer(prefix: string): Promise<RunningThreePaceServer> {
  process.env.THREE_PACE_TEST_MODE = "1";
  process.env.THREE_PACE_DEMO_SEED = "0";
  const dataDir = makeTempDir(prefix);
  const srv = await startThreePaceServer({ host: "127.0.0.1", port: 0, dataDir });
  servers.push(srv);
  return srv;
}

afterEach(async () => {
  while (servers.length > 0) {
    const srv = servers.pop()!;
    await srv.close();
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

describe("v0.6.8 Track 1: Non-Destructive Compaction, Inbox Overhaul, Bot Concurrency & Model Lab APIs", () => {
  it("1. clearOrCompactThread('compact') preserves ALL existing UI messages, sets contextSummary, appends divider, and seeds fresh CLI context", async () => {
    const srv = await startIsolatedServer("3pace-v068-compact-");
    const botRes = await fetch(`${srv.baseUrl}/api/bots`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "CompactBot", title: "Architect", engine: "claude", model: "claude-opus-4-6" }),
    });
    expect(botRes.status).toBe(200);
    const { bot } = (await botRes.json()) as { ok: boolean; bot: Bot };
    const threadId = bot.dmThreadId;

    const seededIds: string[] = [];
    srv.store.mutate("seed_10_messages", (snap) => {
      const list: Message[] = [];
      for (let i = 1; i <= 10; i += 1) {
        const id = `msg_hist_${i}`;
        seededIds.push(id);
        list.push({
          id,
          threadId,
          role: i % 2 === 1 ? "user" : "bot",
          senderName: i % 2 === 1 ? snap.me.name : bot.name,
          ...(i % 2 === 0 ? { senderBotId: bot.id } : { senderUserId: snap.me.id }),
          kind: "text",
          text: `Turn message #${i} discussing architecture decision alpha-${i}`,
          createdAt: Date.now() - (20 - i) * 1000,
        });
      }
      snap.messagesByThread[threadId] = list;
    });

    const compactRes = clearOrCompactThread(srv.store, threadId, "compact");
    expect(compactRes.ok).toBe(true);

    const snapAfter = srv.store.getSnapshot();
    const msgsAfter = snapAfter.messagesByThread[threadId] ?? [];
    const threadAfter = snapAfter.threads.find((t) => t.id === threadId)!;

    // Non-destructive: ALL 10 original messages are still present in order, plus 1 divider appended at the end
    expect(msgsAfter.length).toBe(11);
    for (let i = 0; i < seededIds.length; i += 1) {
      expect(msgsAfter[i]?.id).toBe(seededIds[i]);
    }
    const divider = msgsAfter[msgsAfter.length - 1]!;
    expect(divider.role).toBe("system");
    expect(divider.kind).toBe("text");
    expect(divider.text).toBe(CONTEXT_COMPACT_DIVIDER_TEXT);

    // Summary metadata persisted on thread
    expect(threadAfter.contextSummary).toBeTruthy();
    expect(threadAfter.contextSummary).toContain("alpha-1");
    expect(threadAfter.contextSummary).toContain("alpha-4");
    expect(typeof threadAfter.compactedAt).toBe("number");
    expect(threadAfter.compactedUpToMessageId).toBe("msg_hist_4");

    // Fresh CLI turn dynamic context includes [已自动压缩的早期对话摘要] + latest 6 turns (not divider)
    const freshDynamic = buildDynamicTurnContext(snapAfter, threadId, bot, false, null, {
      includeHistory: true,
    });
    expect(freshDynamic).toContain("[已自动压缩的早期对话摘要]");
    expect(freshDynamic).toContain(threadAfter.contextSummary!);
    expect(freshDynamic).toContain("Turn message #10");
    expect(freshDynamic).not.toContain(CONTEXT_COMPACT_DIVIDER_TEXT);

    // Resume CLI turn omits compacted summary block
    const resumeDynamic = buildDynamicTurnContext(snapAfter, threadId, bot, false, null, {
      includeHistory: false,
    });
    expect(resumeDynamic).not.toContain("[已自动压缩的早期对话摘要]");
  });

  it("2. shouldAutoCompactContext triggers at 75% watermark for Claude 1M (750k), Gemini 1M (750k), Codex/GPT 400K (300k), and Default/Grok 200K (150k)", () => {
    expect(getModelContextWindowTokens("claude-opus-4-6", "claude")).toBe(1_000_000);
    expect(getModelContextWindowTokens("fable-1", "claude")).toBe(1_000_000);
    expect(getModelContextWindowTokens("gemini-2.5-pro", "gemini")).toBe(1_000_000);
    expect(getModelContextWindowTokens("gpt-5.4", "codex")).toBe(400_000);
    expect(getModelContextWindowTokens("astra-1", "codex")).toBe(400_000);
    expect(getModelContextWindowTokens("grok-4", "grok")).toBe(200_000);
    expect(getModelContextWindowTokens("deepseek-v3", "deepseek")).toBe(200_000);

    // Claude 1M -> 750_000 watermark
    expect(shouldAutoCompactContext(749_999, "claude-opus-4-6", "claude")).toBe(false);
    expect(shouldAutoCompactContext(750_000, "claude-opus-4-6", "claude")).toBe(true);

    // Gemini 1M -> 750_000 watermark
    expect(shouldAutoCompactContext(749_999, "gemini-2.5-pro", "gemini")).toBe(false);
    expect(shouldAutoCompactContext(750_000, "gemini-2.5-pro", "gemini")).toBe(true);

    // Codex / GPT 400K -> 300_000 watermark
    expect(shouldAutoCompactContext(299_999, "gpt-5.4", "codex")).toBe(false);
    expect(shouldAutoCompactContext(300_000, "gpt-5.4", "codex")).toBe(true);

    // Default / Grok 200K -> 150_000 watermark
    expect(shouldAutoCompactContext(149_999, "grok-4", "grok")).toBe(false);
    expect(shouldAutoCompactContext(150_000, "grok-4", "grok")).toBe(true);
  });

  it("3. Inbox DELETE /api/inbox/:itemId, POST /api/inbox/clear-read, and script_routine_alert in-place deduplication", async () => {
    const srv = await startIsolatedServer("3pace-v068-inbox-");
    const now = Date.now();

    srv.store.mutate("seed_inbox_items", (snap) => {
      snap.inbox = [
        {
          id: "inb_read_info_1",
          kind: "resource_shared",
          title: "Read info #1",
          body: "body 1",
          fromNodeId: "local",
          fromName: "Bot",
          status: "info",
          read: true,
          bucket: "reminders",
          sourceChannel: "internal",
          createdAt: now - 1000,
        },
        {
          id: "inb_read_pending_2",
          kind: "friend_request",
          title: "Pending friend req (even if read)",
          body: "body 2",
          fromNodeId: "peer_1",
          fromName: "Alice",
          status: "pending",
          read: true,
          bucket: "reminders",
          sourceChannel: "internal",
          createdAt: now - 2000,
        },
        {
          id: "inb_unread_info_3",
          kind: "resource_shared",
          title: "Unread info #3",
          body: "body 3",
          fromNodeId: "local",
          fromName: "Bot",
          status: "info",
          read: false,
          bucket: "reminders",
          sourceChannel: "internal",
          createdAt: now - 3000,
        },
        {
          id: "inb_delete_me",
          kind: "resource_shared",
          title: "Single delete target",
          body: "body 4",
          fromNodeId: "local",
          fromName: "Bot",
          status: "info",
          read: false,
          bucket: "reminders",
          sourceChannel: "internal",
          createdAt: now - 4000,
        },
      ] as InboxItem[];
    });

    // DELETE /api/inbox/:itemId
    const delRes = await fetch(`${srv.baseUrl}/api/inbox/inb_delete_me`, { method: "DELETE" });
    expect(delRes.status).toBe(200);
    const delJson = (await delRes.json()) as { ok: boolean; deletedId: string };
    expect(delJson).toEqual({ ok: true, deletedId: "inb_delete_me" });
    expect((srv.store.getSnapshot().inbox ?? []).some((i) => i.id === "inb_delete_me")).toBe(false);

    // Deleting missing ID -> 404
    const del404 = await fetch(`${srv.baseUrl}/api/inbox/nonexistent_id`, { method: "DELETE" });
    expect(del404.status).toBe(404);

    // POST /api/inbox/clear-read removes only read && status !== "pending"
    const clearRes = await fetch(`${srv.baseUrl}/api/inbox/clear-read`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    expect(clearRes.status).toBe(200);
    const clearJson = (await clearRes.json()) as { ok: boolean; removedCount: number };
    expect(clearJson).toEqual({ ok: true, removedCount: 1 });
    const remainingIds = (srv.store.getSnapshot().inbox ?? []).map((i) => i.id);
    expect(remainingIds).not.toContain("inb_read_info_1");
    expect(remainingIds).toContain("inb_read_pending_2");
    expect(remainingIds).toContain("inb_unread_info_3");

    // Duplicate script_routine_alert merges in-place with repeatCount incremented and moves to top
    const created = createScriptRoutine(srv.store, {
      name: "Health Check",
      command: "echo 'boom' >&2; exit 2",
      schedule: "*/5 * * * *",
      enabled: true,
      notifyMode: "inbox_only",
    });
    expect(created.ok).toBe(true);
    const routineId = created.routine!.id;

    const run1 = await runScriptRoutine(srv.store, routineId);
    expect(run1.ok).toBe(true);
    expect(run1.inboxItem?.kind).toBe("script_routine_alert");
    const firstAlertId = run1.inboxItem!.id;
    expect((run1.inboxItem?.metadata as Record<string, unknown>)?.repeatCount).toBe(1);

    // Mark it read and push another item above it to verify in-place move-to-top + read=false
    srv.store.mutate("mark_alert_read_and_prepend", (snap) => {
      const alert = snap.inbox?.find((i) => i.id === firstAlertId);
      if (alert) alert.read = true;
      snap.inbox?.unshift({
        id: "inb_newer_top",
        kind: "resource_shared",
        title: "Newer item on top",
        body: "top",
        fromNodeId: "local",
        fromName: "Bot",
        status: "info",
        read: false,
        bucket: "reminders",
        sourceChannel: "internal",
        createdAt: Date.now() + 500,
      });
    });

    const run2 = await runScriptRoutine(srv.store, routineId);
    expect(run2.ok).toBe(true);
    const inboxAfter2 = srv.store.getSnapshot().inbox ?? [];
    const matchingAlerts = inboxAfter2.filter(
      (i) => i.kind === "script_routine_alert" && (i.metadata as Record<string, unknown>)?.routineId === routineId,
    );
    expect(matchingAlerts.length).toBe(1);
    expect(matchingAlerts[0]?.id).toBe(firstAlertId);
    expect(matchingAlerts[0]?.read).toBe(false);
    expect((matchingAlerts[0]?.metadata as Record<string, unknown>)?.repeatCount).toBe(2);
    expect(inboxAfter2[0]?.id).toBe(firstAlertId);
  });

  it("4. PATCH /api/bots/:botId persists clamped maxConcurrency (1..10) & autoPatrolEnabled, and enqueueBotTurn respects maxConcurrency", async () => {
    const srv = await startIsolatedServer("3pace-v068-bot-");
    const createRes = await fetch(`${srv.baseUrl}/api/bots`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "WorkerBot",
        title: "Engineer",
        engine: "codex",
        model: "gpt-5.4",
      }),
    });
    expect(createRes.status).toBe(200);
    const createdJson = (await createRes.json()) as { ok: boolean; bot: Bot };
    const botId = createdJson.bot.id;

    // Persist maxConcurrency=3 and autoPatrolEnabled=true
    const patch1 = await fetch(`${srv.baseUrl}/api/bots/${botId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ maxConcurrency: 3, autoPatrolEnabled: true }),
    });
    expect(patch1.status).toBe(200);
    const p1Json = (await patch1.json()) as { ok: boolean; bot: Bot };
    expect(p1Json.bot.maxConcurrency).toBe(3);
    expect(p1Json.bot.autoPatrolEnabled).toBe(true);

    // Clamp > 10 to 10 and < 1 to 1
    const patchHigh = await fetch(`${srv.baseUrl}/api/bots/${botId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ maxConcurrency: 99, autoPatrolEnabled: false }),
    });
    const pHighJson = (await patchHigh.json()) as { ok: boolean; bot: Bot };
    expect(pHighJson.bot.maxConcurrency).toBe(10);
    expect(pHighJson.bot.autoPatrolEnabled).toBe(false);

    const patchLow = await fetch(`${srv.baseUrl}/api/bots/${botId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ maxConcurrency: 0 }),
    });
    const pLowJson = (await patchLow.json()) as { ok: boolean; bot: Bot };
    expect(pLowJson.bot.maxConcurrency).toBe(1);

    // Set maxConcurrency = 2 and verify enqueueBotTurn allows 2 concurrent slots and queues the 3rd
    await fetch(`${srv.baseUrl}/api/bots/${botId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ maxConcurrency: 2 }),
    });

    const releases: Array<() => void> = [];
    let running = 0;
    let peakRunning = 0;
    const makeTask = () => () =>
      new Promise<void>((resolve) => {
        running += 1;
        peakRunning = Math.max(peakRunning, running);
        releases.push(() => {
          running -= 1;
          resolve();
        });
      });

    const dmThreadId = createdJson.bot.dmThreadId;
    const r1 = enqueueBotTurn(srv.store, botId, dmThreadId, makeTask());
    const r2 = enqueueBotTurn(srv.store, botId, dmThreadId, makeTask());
    const r3 = enqueueBotTurn(srv.store, botId, dmThreadId, makeTask());

    expect(r1.queued).toBe(false);
    expect(r2.queued).toBe(false);
    expect(r3.queued).toBe(true);
    expect(r3.queueLength).toBe(1);

    // Let microtasks start
    await new Promise((r) => setTimeout(r, 10));
    expect(peakRunning).toBe(2);

    // Release all tasks cleanly
    while (releases.length > 0) {
      releases.shift()!();
      await new Promise((r) => setTimeout(r, 10));
    }
    expect(running).toBe(0);
  });

  it("5. GET /api/model-lab/leaderboard returns domain-segmented ELO & POST /api/model-lab/runs/:runId/adopt creates Doc or posts to thread", async () => {
    const srv = await startIsolatedServer("3pace-v068-modellab-");
    const now = Date.now();

    const codingRun: ModelLabArenaRunRecord = {
      id: "mlrun_coding_1",
      createdAt: now - 5000,
      prompt: "Implement a lock-free ring buffer in TypeScript",
      domain: "backend",
      results: [
        {
          id: "cand_claude",
          engine: "claude",
          model: "claude-opus-4-6",
          label: "Claude Opus 4.6",
          skillNames: [],
          output: "export class RingBuffer<T> { /* winner implementation */ }",
          durationMs: 1400,
          charCount: 55,
          inputTokens: 100,
          outputTokens: 200,
          totalTokens: 300,
          estimatedCostUsd: 0.01,
          metricsEstimated: false,
          ok: true,
        },
        {
          id: "cand_gpt",
          engine: "codex",
          model: "gpt-5.4",
          label: "GPT-5.4",
          skillNames: [],
          output: "export class SimpleQueue<T> {}",
          durationMs: 1800,
          charCount: 30,
          inputTokens: 100,
          outputTokens: 120,
          totalTokens: 220,
          estimatedCostUsd: 0.008,
          metricsEstimated: false,
          ok: true,
        },
      ],
      judgeResults: [
        {
          judgeId: "j1",
          judgeLabel: "Judge",
          engine: "gemini",
          model: "gemini-2.5-pro",
          ok: true,
          scores: [
            { candidateId: "cand_claude", score: 9.4, comment: "Excellent" },
            { candidateId: "cand_gpt", score: 8.1, comment: "Good" },
          ],
        },
      ],
      bestScore: 9.4,
    };
    saveModelLabRun(srv.store.dataDir, codingRun);

    const lbRes = await fetch(`${srv.baseUrl}/api/model-lab/leaderboard`);
    expect(lbRes.status).toBe(200);
    const lb = (await lbRes.json()) as ModelLabLeaderboardResponse;
    expect(lb.ok).toBe(true);
    expect(Array.isArray(lb.overall)).toBe(true);
    expect(Array.isArray(lb.coding)).toBe(true);
    expect(Array.isArray(lb.design)).toBe(true);
    expect(Array.isArray(lb.research)).toBe(true);
    expect(lb.coding.length).toBe(2);
    expect(lb.coding[0]?.modelId).toBe("claude-opus-4-6");
    expect(lb.coding[0]?.wins).toBe(1);
    expect(lb.coding[0]?.losses).toBe(0);
    expect(lb.coding[0]?.winRate).toBe(1);
    expect(lb.coding[0]?.elo).toBeGreaterThan(1200);
    expect(lb.coding[0]?.avgLatencyMs).toBe(1400);
    expect(lb.coding[0]?.matches).toBe(1);
    expect(lb.coding[1]?.modelId).toBe("gpt-5.4");
    expect(lb.coding[1]?.losses).toBe(1);
    expect(lb.coding[1]?.elo).toBeLessThan(1200);

    // Adopt into a new 3pace Doc
    const adoptDocRes = await fetch(`${srv.baseUrl}/api/model-lab/runs/mlrun_coding_1/adopt`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ mode: "doc", title: "Adopted RingBuffer" }),
    });
    expect(adoptDocRes.status).toBe(200);
    const adoptDocJson = (await adoptDocRes.json()) as { ok: boolean; docId?: string };
    expect(adoptDocJson.ok).toBe(true);
    expect(adoptDocJson.docId).toBeTruthy();
    const createdDoc = srv.store.getSnapshot().docs.find((d) => d.id === adoptDocJson.docId);
    expect(createdDoc?.kind).toBe("doc");
    expect(createdDoc?.title).toBe("Adopted RingBuffer");
    expect(createdDoc?.content).toContain("RingBuffer");

    // Adopt into a target thread (create a bot first so we have a thread)
    const botForThreadRes = await fetch(`${srv.baseUrl}/api/bots`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "AdoptTargetBot", title: "Dev", engine: "codex", model: "gpt-5.4" }),
    });
    const { bot: adoptTargetBot } = (await botForThreadRes.json()) as { ok: boolean; bot: Bot };
    const targetThreadId = adoptTargetBot.dmThreadId;
    const adoptThreadRes = await fetch(`${srv.baseUrl}/api/model-lab/runs/mlrun_coding_1/adopt`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ mode: "thread", threadId: targetThreadId }),
    });
    expect(adoptThreadRes.status).toBe(200);
    const adoptThreadJson = (await adoptThreadRes.json()) as { ok: boolean; messageId?: string };
    expect(adoptThreadJson.ok).toBe(true);
    expect(adoptThreadJson.messageId).toBeTruthy();
    const postedMsg = (srv.store.getSnapshot().messagesByThread[targetThreadId] ?? []).find(
      (m) => m.id === adoptThreadJson.messageId,
    );
    expect(postedMsg?.text).toContain("RingBuffer");
  });

  it("6. Celine proactively triggers natural Chinese briefing on new real emails even with no emailWorkflowTriggers and while busy", async () => {
    const srv = await startIsolatedServer("3pace-v068-celine-email-");
    const botRes = await fetch(`${srv.baseUrl}/api/bots`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Celine", title: "个人助理", engine: "claude", model: "claude-opus-4-6" }),
    });
    const { bot: celine } = (await botRes.json()) as { ok: boolean; bot: Bot };
    srv.store.mutate("set_assistant_and_busy", (snap) => {
      snap.me.name = "Jasper";
      snap.me.assistantBotId = celine.id;
      const b = snap.bots.find((x) => x.id === celine.id);
      if (b) b.busy = true;
    });

    const http = await import("node:http");
    const mockSrv = http.createServer(gmailQueryAware((req, res) => {
      const url = new URL(req.url || "/", "http://127.0.0.1");
      const send = (status: number, payload: unknown) => {
        res.writeHead(status, { "Content-Type": "application/json" });
        res.end(JSON.stringify(payload));
      };
      if (req.method === "GET" && url.pathname === "/api/v3.1/connected_accounts") {
        return send(200, {
          items: [
            {
              id: "ca_gmail_v068_test",
              user_id: "3pace_test_user",
              status: "ACTIVE",
              toolkit: { slug: "gmail" },
            },
          ],
        });
      }
      if (req.method === "POST" && url.pathname === "/api/v3.1/tool_router/session") {
        return send(200, { session_id: "trs_v068", mcp: { url: `http://127.0.0.1:${port}/mcp/trs_v068` } });
      }
      if (req.method === "POST" && url.pathname === "/api/v3/tools/execute/GMAIL_FETCH_EMAILS") {
        return send(200, {
          successful: true,
          data: {
            messages: [
              {
                messageId: "gmail_real_001",
                sender: "alice@partner.io",
                subject: "Q4 Contract Signature Ready",
                messageText: "Hi Jasper, please review and sign the Q4 contract by Friday.",
                messageTimestamp: new Date().toISOString(),
              },
            ],
          },
        });
      }
      return send(404, { error: "not found" });
    }));
    await new Promise<void>((resolve) => mockSrv.listen(0, "127.0.0.1", () => resolve()));
    const addr = mockSrv.address();
    const port = typeof addr === "object" && addr ? addr.port : 0;
    const prevComposioEnv = process.env.THREE_PACE_COMPOSIO_API;
    process.env.THREE_PACE_COMPOSIO_API = `http://127.0.0.1:${port}/api/v3.1`;
    writeComposioConfig(srv.store.dataDir, { apiKey: "ak_test_email", userId: "3pace_test_user" });

    try {
      saveAssistantHeartbeatConfig(srv.store.dataDir, {
        enabled: true,
        emailWorkflowTriggers: [],
      });

      const triggeredPayloads: Array<{ botId: string; threadId: string; prompt: string }> = [];
      const hb = await runAssistantHeartbeatOnce(srv.store, srv.store.dataDir, {
        force: true,
        triggerBotTurn: async (payload) => {
          triggeredPayloads.push({
            botId: payload.botId,
            threadId: payload.threadId,
            prompt: payload.prompt,
          });
        },
      });

      expect(hb.ok).toBe(true);
      expect(hb.wokeAssistantBot).toBe(true);
      expect(triggeredPayloads.length).toBe(1);
      expect(triggeredPayloads[0]?.botId).toBe(celine.id);
      expect(triggeredPayloads[0]?.threadId).toBe(celine.dmThreadId);
      expect(triggeredPayloads[0]?.prompt).toContain("Jasper");
      expect(triggeredPayloads[0]?.prompt).toContain("Q4 Contract Signature Ready");
      expect(triggeredPayloads[0]?.prompt).not.toContain('{"sender":');
    } finally {
      if (prevComposioEnv === undefined) delete process.env.THREE_PACE_COMPOSIO_API;
      else process.env.THREE_PACE_COMPOSIO_API = prevComposioEnv;
      await new Promise<void>((resolve) => mockSrv.close(() => resolve()));
    }
  });
});
