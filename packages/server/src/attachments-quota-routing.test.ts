import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import type {
  AppBootstrapSnapshot,
  Bot,
  CoreWorkflowRhythm,
  EngineAccountStatus,
  MacPermissionItem,
  Message,
  ModelBenchmarkEntry,
  ModelDomainPreferences,
  Project,
  RuntimeEnvironmentStatus,
} from "@3pace/shared";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  SUPPORTED_VENDORS,
  buildDefaultModelTierRouting,
  canModelCompeteInTier,
  deriveModelPriceTier,
  inferVendorAndEngine,
  normalizeVendorName,
  parseArtificialAnalysisLeaderboardHtml,
  resolveTopModelsForTier,
} from "./ai/aa-sync.ts";
import {
  addEngineAccount,
  discoverModelsForEngine,
  formatModelDisplayName,
  getEngineStatuses,
  resolveApiCredentials,
  saveEngineConfig,
  updateEngineAccount,
} from "./ai/engines.ts";
import { runOpenAiCompatEngineStream } from "./ai/stream-exec.ts";
import { parseBlindJudgeScores } from "./ai/model-lab-arena.ts";
import { clearLiveQuotaCache, parseAgyUsageCommandJson, parseClaudeOauthUsage, parseCodexWhamUsage } from "./ai/quota-live.ts";
import { CONTEXT_COMPACT_DIVIDER_TEXT } from "./chat-engine.ts";
import { ThreePaceStore } from "./db.ts";
import { startThreePaceServer, type RunningThreePaceServer } from "./index.ts";
import { installCliProbeFixture } from "./test-support/cliProbeFixture.ts";

// default Claude / Codex accounts are asserted below: detectable CLIs in any environment (empty HOME, minimal PATH)
const cliProbe = installCliProbeFixture(["claude", "codex"]);
afterAll(() => cliProbe.dispose());

describe("Attachments, Engine Quotas, Message Retry/Compact, and AA Routing", () => {
  let tmpDir: string;
  let srv: RunningThreePaceServer;

  beforeEach(async () => {
    process.env.THREE_PACE_TEST_MODE = "1";
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "3pace-att-quota-"));
    srv = await startThreePaceServer({ port: 0, dataDir: tmpDir });
    await fetch(`${srv.baseUrl}/api/onboarding`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        myName: "Jasper",
        assistant: { name: "Celine", avatarShape: "blob", avatarColor: "blue" },
      }),
    });
  });

  afterEach(async () => {
    await srv.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("uploads, serves, and persists image & text attachments on messages", async () => {
    const csvB64 = Buffer.from("month,revenue\n2026-11,128000\n", "utf8").toString("base64");
    const upRes = await fetch(`${srv.baseUrl}/api/attachments`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "november.csv",
        mimeType: "text/csv",
        dataBase64: csvB64,
      }),
    });
    expect(upRes.status).toBe(200);
    const upJson = (await upRes.json()) as { ok: boolean; attachment: { id: string; url: string; textPreview?: string; kind: string } };
    expect(upJson.ok).toBe(true);
    expect(upJson.attachment.kind).toBe("file");
    expect(upJson.attachment.textPreview).toContain("128000");

    const fileGet = await fetch(`${srv.baseUrl}${upJson.attachment.url}`);
    expect(fileGet.status).toBe(200);
    expect(await fileGet.text()).toContain("november.csv".slice(0, 0) + "128000");

    const snap = srv.store.getSnapshot();
    const threadId = snap.threads[0]!.id;
    const msgRes = await fetch(`${srv.baseUrl}/api/threads/${encodeURIComponent(threadId)}/messages`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        text: "帮我看下这份月度数据",
        attachments: [upJson.attachment],
      }),
    });
    expect(msgRes.status).toBe(200);
    const updatedMsgs = srv.store.getSnapshot().messagesByThread[threadId] ?? [];
    expect(updatedMsgs.some((m) => m.attachments?.[0]?.id === upJson.attachment.id)).toBe(true);
  });

  it("returns engine quota readings and supports message retry, delete, and thread compact", async () => {
    const engRes = await fetch(`${srv.baseUrl}/api/engines/status`);
    expect(engRes.status).toBe(200);
    const engJson = (await engRes.json()) as { engines: Array<{ engine: string; quota?: { fiveHourUsedPct: number; resetLabel?: string } }> };
    expect(engJson.engines.length).toBeGreaterThan(0);
    expect(typeof engJson.engines[0]?.quota?.fiveHourUsedPct).toBe("number");

    const threadId = srv.store.getSnapshot().threads[0]!.id;
    for (let i = 0; i < 4; i++) {
      await fetch(`${srv.baseUrl}/api/threads/${encodeURIComponent(threadId)}/messages`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: `测试消息 ${i + 1}` }),
      });
    }

    const beforeCompact = (srv.store.getSnapshot().messagesByThread[threadId] ?? []).length;
    expect(beforeCompact).toBeGreaterThan(6);

    const compactRes = await fetch(`${srv.baseUrl}/api/threads/${encodeURIComponent(threadId)}/compact`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    expect(compactRes.status).toBe(200);
    const compactJson = (await compactRes.json()) as { ok: boolean; compacted?: boolean; compactedCount?: number };
    expect(compactJson.ok).toBe(true);
    expect(compactJson.compacted).toBe(true);
    expect(compactJson.compactedCount).toBe(beforeCompact - 6);
    // Compaction is non-destructive (v0.6.8): full visible history is kept and a single
    // system divider is appended; older turns are folded into thread.contextSummary.
    const afterCompact = srv.store.getSnapshot().messagesByThread[threadId] ?? [];
    expect(afterCompact.length).toBe(beforeCompact + 1);
    const divider = afterCompact[afterCompact.length - 1]!;
    expect(divider.role).toBe("system");
    expect(divider.text).toBe(CONTEXT_COMPACT_DIVIDER_TEXT);
    const compactedThread = srv.store.getSnapshot().threads.find((t) => t.id === threadId)!;
    expect(compactedThread.contextSummary).toBeTruthy();
    expect(typeof compactedThread.compactedAt).toBe("number");

    const lastUser = [...afterCompact].reverse().find((m) => m.role === "user")!;
    const retryRes = await fetch(
      `${srv.baseUrl}/api/threads/${encodeURIComponent(threadId)}/messages/${encodeURIComponent(lastUser.id)}/retry`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: "编辑后重新发送的问题" }),
      },
    );
    expect(retryRes.status).toBe(200);
    const afterRetry = srv.store.getSnapshot().messagesByThread[threadId] ?? [];
    expect(afterRetry.some((m) => m.text === "编辑后重新发送的问题")).toBe(true);
  });

  it("saves module dispatch routing and syncs Artificial Analysis benchmark metrics", async () => {
    const routeRes = await fetch(`${srv.baseUrl}/api/model-lab/routing`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        moduleRouting: [
          { moduleId: "debug", label: "系统排错", engine: "codex", model: "gpt-6.2-sol", botId: null },
        ],
      }),
    });
    expect(routeRes.status).toBe(200);
    expect(srv.store.getSnapshot().moduleRouting?.[0]?.moduleId).toBe("debug");

    const aaRes = await fetch(`${srv.baseUrl}/api/model-lab/sync-aa`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    expect(aaRes.status).toBe(200);
    const aaJson = (await aaRes.json()) as {
      ok: boolean;
      version: string;
      models: ModelBenchmarkEntry[];
    };
    expect(aaJson.ok).toBe(true);
    expect(aaJson.version).toBe("v5.0.2");
    expect(aaJson.models.length).toBeGreaterThanOrEqual(19);

    // Verify ZERO fake 90+ scores and exact real AA v5.0.2 scores
    expect(aaJson.models.every((m) => m.aaIntelligence === null || m.aaIntelligence < 90)).toBe(true);
    const fable = aaJson.models.find((m) => m.model === "claude-fable-5-2")!;
    expect(fable.aaIntelligence).toBe(65);
    expect(fable.aaCostToRunUsd).toBe(26.54);
    expect(fable.aaTimeMin).toBe(41.6);
    expect(fable.aaTtftSec).toBe(209.68);
    expect(fable.contextWindow).toBe("1M");
    expect(fable.vendor).toBe("Anthropic");

    const astra = aaJson.models.find((m) => m.model === "gpt-6.2-astra")!;
    expect(astra.aaIntelligence).toBe(62);
    expect(astra.aaCostToRunUsd).toBe(4.0);

    const neon = aaJson.models.find((m) => m.model === "gemini-4-neon")!;
    expect(neon.aaIntelligence).toBe(62);

    // Extra local-only models not on AA leaderboard have aaIntelligence: null (zero fake scores)
    const sonnet5 = aaJson.models.find((m) => m.model === "claude-sonnet-5")!;
    expect(sonnet5).toBeDefined();
    expect(sonnet5.aaIntelligence).toBeNull();

    // Multi-effort tiers are preserved distinctly, with zero duplicate (model, effortTier) across codex/openai or gemini/antigravity
    const solRows = aaJson.models.filter((m) => m.model === "gpt-6.2-sol");
    expect(solRows.length).toBeGreaterThanOrEqual(1);
    expect(new Set(solRows.map((m) => m.effortTier ?? "default")).size).toBe(solRows.length);

    const neonRows = aaJson.models.filter((m) => m.model === "gemini-4-neon");
    expect(neonRows.length).toBeGreaterThanOrEqual(1);
    expect(new Set(neonRows.map((m) => m.effortTier ?? "default")).size).toBe(neonRows.length);
  });

  it("formats model display names, parses AA SSR HTML leaderboard rows, and saves AA API key", async () => {
    expect(formatModelDisplayName("claude-fable-5-2")).toBe("Claude Fable 5.2");
    expect(formatModelDisplayName("claude-opus-5-5")).toBe("Claude Opus 5.5");
    expect(formatModelDisplayName("claude-sonnet-5")).toBe("Claude Sonnet 5");
    expect(formatModelDisplayName("gpt-6.2-astra")).toBe("GPT-6.2 Astra");
    expect(formatModelDisplayName("gpt-6-2-astra")).toBe("GPT-6.2 Astra");
    expect(formatModelDisplayName("gpt-6.2-sol")).toBe("GPT-6.2 Sol");
    expect(formatModelDisplayName("gpt-6-2-sol")).toBe("GPT-6.2 Sol");

    const claudeModels = discoverModelsForEngine("claude").map((m) => m.id);
    expect(claudeModels).toEqual([
      "claude-fable-5-2",
      "claude-opus-5-5",
      "claude-sonnet-5-5",
      "claude-sonnet-5",
      "claude-haiku-5-5",
      "claude-opus-4-6",
      "claude-sonnet-4-6",
    ]);
    const geminiModels = discoverModelsForEngine("gemini").map((m) => m.id);
    expect(geminiModels).toEqual([
      "gemini-4-neon",
      "gemini-4-carbon",
      "gemini-4-hydrogen",
      "gemini-4-argon",
    ]);

    const sampleHtml = `
      <table><tbody>
        <tr>
          <td><a href="/models/claude-fable-5-2">Claude Fable 5.2 Max, Default Fallback</a></td>
          <td>65</td><td>$26.54</td><td>41.6</td><td>209.68</td><td>1M</td>
        </tr>
        <tr>
          <td><a href="/models/gpt-6-2-astra">GPT-6.2 Astra Max</a></td>
          <td>62</td><td>$4.00</td><td>17.2</td><td>195.19</td><td>1M</td>
        </tr>
        <tr>
          <td><a href="/models/gemini-4-neon">Gemini 4 Neon Xhigh</a></td>
          <td>62</td><td>$6.44</td><td>23.4</td><td>65.39</td><td>1M</td>
        </tr>
        <tr>
          <td><a href="/models/qwen4-max">Qwen4 Max</a></td>
          <td>43</td><td>--</td><td>--</td><td>65.08</td><td>984k</td>
        </tr>
        <tr>
          <td><a href="/models/llama-4-maverick">Llama 4 Maverick</a></td>
          <td>42</td><td>--</td><td>--</td><td>12.40</td><td>1M</td>
        </tr>
      </tbody></table>
    `;
    const parsedRows = parseArtificialAnalysisLeaderboardHtml(sampleHtml);
    // Filtered to the 8 official SUPPORTED_VENDORS (Qwen4 Max included as Alibaba/qwen; Meta/Llama excluded!)
    expect(parsedRows).toHaveLength(4);
    expect(parsedRows[0]).toMatchObject({
      model: "claude-fable-5-2",
      displayName: "Claude Fable 5.2 (Max)",
      vendor: "Anthropic",
      engine: "claude",
      aaIntelligence: 65,
      aaCostToRunUsd: 26.54,
      aaTimeMin: 41.6,
      aaTtftSec: 209.68,
      contextWindow: "1M",
    });
    expect(parsedRows[1]?.model).toBe("gpt-6.2-astra");
    expect(parsedRows[1]?.displayName).toBe("GPT-6.2 Astra (Max)");
    expect(parsedRows[2]?.displayName).toBe("Gemini 4 Neon (Xhigh)");
    expect(parsedRows[3]).toMatchObject({
      model: "qwen4-max",
      vendor: "Alibaba",
      engine: "qwen",
    });
    expect(parsedRows.some((r) => r.model === "llama-4-maverick")).toBe(false);

    // Save AA API key & test live HTML sync via mock HTTP server
    const keyRes = await fetch(`${srv.baseUrl}/api/model-lab/aa-key`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ aaApiKey: "aa-live-test-key-123" }),
    });
    expect(keyRes.status).toBe(200);
    expect(((await keyRes.json()) as { ok: boolean; hasApiKey: boolean }).hasApiKey).toBe(true);

    let receivedApiKey = "";
    const mockAaServer = http.createServer((req, res) => {
      receivedApiKey = String(req.headers["x-api-key"] ?? "");
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(sampleHtml);
    });
    await new Promise<void>((r) => mockAaServer.listen(0, "127.0.0.1", () => r()));
    const aaPort = (mockAaServer.address() as AddressInfo).port;
    const prevAaUrl = process.env.THREE_PACE_AA_API_URL;
    process.env.THREE_PACE_AA_API_URL = `http://127.0.0.1:${aaPort}/leaderboards/models`;
    try {
      const liveRes = await fetch(`${srv.baseUrl}/api/model-lab/sync-aa`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
      expect(liveRes.status).toBe(200);
      const liveJson = (await liveRes.json()) as {
        ok: boolean;
        source: string;
        hasApiKey: boolean;
        models: ModelBenchmarkEntry[];
      };
      expect(liveJson.source).toBe("live");
      expect(liveJson.hasApiKey).toBe(true);
      expect(receivedApiKey).toBe("aa-live-test-key-123");
      expect(fs.existsSync(path.join(tmpDir, "aa-leaderboard-cache.json"))).toBe(true);
      expect(liveJson.models[0]?.displayName).toBe("Claude Fable 5.2 (Max)");
      expect(liveJson.models[0]?.aaIntelligence).toBe(65);
    } finally {
      if (prevAaUrl === undefined) delete process.env.THREE_PACE_AA_API_URL;
      else process.env.THREE_PACE_AA_API_URL = prevAaUrl;
      await new Promise<void>((r) => mockAaServer.close(() => r()));
    }
  });

  it("parses real 5h/7d Codex & Claude quotas, unifies Antigravity with Gemini without fake 100% labels, and supports cloud AA feed + 6h throttle", async () => {
    clearLiveQuotaCache();
    const codexParsed = parseCodexWhamUsage({
      plan_type: "pro",
      rate_limit: {
        primary_window: { used_percent: 22, limit_window_seconds: 18000, reset_at: 1800000000 },
        secondary_window: { used_percent: 41, limit_window_seconds: 604800, reset_at: 1800500000 },
      },
    });
    expect(codexParsed).toMatchObject({
      fiveHourAvailable: true,
      fiveHourUsedPct: 22,
      fiveHourLeftPct: 78,
      sevenDayAvailable: true,
      weeklyUsedPct: 41,
      sevenDayLeftPct: 59,
      planLabel: "ChatGPT Pro",
    });

    const claudeParsed = parseClaudeOauthUsage({
      five_hour: { utilization: 0.15, resets_at: "2026-12-03T02:00:00Z" },
      seven_day: { utilization: 0.34, resets_at: "2026-12-08T00:00:00Z" },
    });
    expect(claudeParsed).toMatchObject({
      fiveHourAvailable: true,
      fiveHourUsedPct: 15,
      fiveHourLeftPct: 85,
      sevenDayAvailable: true,
      weeklyUsedPct: 34,
      sevenDayLeftPct: 66,
    });

    const statusRes = await fetch(`${srv.baseUrl}/api/engines/status`);
    const statusJson = (await statusRes.json()) as { engines: EngineAccountStatus[] };
    const codex = statusJson.engines.find((e) => e.engine === "codex")!;
    const claude = statusJson.engines.find((e) => e.engine === "claude")!;
    const antigravity = statusJson.engines.find((e) => e.engine === "antigravity")!;
    const gemini = statusJson.engines.find((e) => e.engine === "gemini")!;
    expect(codex.label).toBe("ChatGPT");
    expect(claude.label).toBe("Claude");
    expect(antigravity.label).toBe("Gemini");
    expect(gemini.label).toBe("Gemini");
    expect(antigravity.available).toBe(gemini.available);
    // Zero fabricated "5h 剩余 100%" when no real live 5h window was returned
    expect(antigravity.quota?.fiveHourAvailable).toBe(false);
    expect(antigravity.quota?.resetLabel ?? "").not.toContain("100%");

    // Static cloud feed via THREE_PACE_AA_FEED_URL + 6h cache throttle when force: false
    let feedHits = 0;
    const feedServer = http.createServer((_req, res) => {
      feedHits += 1;
      res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
      res.end(
        JSON.stringify({
          version: "v5.0.2",
          data: [
            {
              slug: "claude-fable-5-2",
              name: "Claude Fable 5.2 (Max)",
              vendor: "Anthropic",
              aaIntelligence: 65,
              aaCostToRunUsd: 26.54,
            },
          ],
        }),
      );
    });
    await new Promise<void>((r) => feedServer.listen(0, "127.0.0.1", () => r()));
    const feedPort = (feedServer.address() as AddressInfo).port;
    const prevFeedUrl = process.env.THREE_PACE_AA_FEED_URL;
    process.env.THREE_PACE_AA_FEED_URL = `http://127.0.0.1:${feedPort}/aa-v5-leaderboard.json`;
    try {
      const manualSync = await fetch(`${srv.baseUrl}/api/model-lab/sync-aa`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ force: true }),
      });
      expect(((await manualSync.json()) as { source: string }).source).toBe("live");
      expect(feedHits).toBe(1);

      const throttledSync = await fetch(`${srv.baseUrl}/api/model-lab/sync-aa`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ force: false }),
      });
      expect(((await throttledSync.json()) as { source: string }).source).toBe("cached");
      expect(feedHits).toBe(1);
    } finally {
      if (prevFeedUrl === undefined) delete process.env.THREE_PACE_AA_FEED_URL;
      else process.env.THREE_PACE_AA_FEED_URL = prevFeedUrl;
      await new Promise<void>((r) => feedServer.close(() => r()));
    }
  });

  it("supports multi-judge blind arena (>4 candidates), domain capability prefs auto-routing, macOS permissions API, exclusiveProjectId, and history task ledger", async () => {
    // 1)Localized Chinese CoreWorkflowRhythm description ("测试先行" instead of "TDD")
    const cwRes = await fetch(`${srv.baseUrl}/api/core-workflows`);
    const cwJson = (await cwRes.json()) as { coreWorkflows: CoreWorkflowRhythm[] };
    const dailyWf = cwJson.coreWorkflows.find((w) => w.id === "daily")!;
    expect(dailyWf.description).toBe("自己做 · 测试先行 · 中思考");

    // 2) Multi-judge blind arena with 5 candidates (no 4-cap!) + parseBlindJudgeScores
    const parsedBlind = parseBlindJudgeScores(
      '```json\n{"scores":[{"slot":"A","score":91,"comment":"精准"},{"slot":"B","score":84,"comment":"稳健"}]}\n```',
      new Map([
        ["A", "cand_1"],
        ["B", "cand_2"],
      ]),
    );
    expect(parsedBlind).toEqual([
      { candidateId: "cand_1", slot: "A", score: 91, comment: "精准" },
      { candidateId: "cand_2", slot: "B", score: 84, comment: "稳健" },
    ]);

    const arenaRes = await fetch(`${srv.baseUrl}/api/model-lab/arena`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        prompt: "设计一个零死锁的 SQLite 队列调度器",
        candidates: [
          { id: "c1", engine: "claude", model: "claude-fable-5-2", label: "Claude Fable 5.2" },
          { id: "c2", engine: "codex", model: "gpt-6.2-astra", label: "GPT-6.2 Astra" },
          { id: "c3", engine: "antigravity", model: "gemini-4-neon", label: "Gemini 4 Neon" },
          { id: "c4", engine: "claude", model: "claude-opus-5-5", label: "Claude Opus 5.5" },
          { id: "c5", engine: "codex", model: "gpt-6.2-sol", label: "GPT-6.2 Sol" },
        ],
        judges: [
          { id: "j1", engine: "claude", model: "claude-fable-5-2", label: "Judge Claude" },
          { id: "j2", engine: "codex", model: "gpt-6.2-astra", label: "Judge GPT" },
        ],
      }),
    });
    expect(arenaRes.status).toBe(200);
    const arenaJson = (await arenaRes.json()) as {
      ok: boolean;
      results: Array<{ id: string; slot?: string }>;
      judgeResults?: Array<{ judgeId: string; ok: boolean; scores: Array<{ candidateId: string; score: number }> }>;
    };
    expect(arenaJson.ok).toBe(true);
    expect(arenaJson.results).toHaveLength(5);
    expect(arenaJson.results.map((r) => r.slot)).toEqual(["A", "B", "C", "D", "E"]);
    expect(arenaJson.judgeResults).toHaveLength(2);
    expect(arenaJson.judgeResults?.[0]?.ok).toBe(true);
    expect(arenaJson.judgeResults?.[0]?.scores).toHaveLength(5);
    expect(arenaJson.judgeResults?.[0]?.scores[0]).toMatchObject({ candidateId: "c1", score: 88 });

    // 3) Domain capability preferences persistence + group auto-routing for 前端 ("frontend")
    const bClaude = (
      await (
        await fetch(`${srv.baseUrl}/api/bots`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name: "ClaudeBot", engine: "claude", model: "claude-fable-5-2" }),
        })
      ).json()
    ) as { bot: Bot };
    const bGemini = (
      await (
        await fetch(`${srv.baseUrl}/api/bots`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name: "GeminiFeBot", engine: "antigravity", model: "gemini-4-neon" }),
        })
      ).json()
    ) as { bot: Bot };

    const grpCreated = (
      await (
        await fetch(`${srv.baseUrl}/api/groups`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            name: "研发群",
            memberBotIds: [bClaude.bot.id, bGemini.bot.id],
            recipientRouting: "auto",
          }),
        })
      ).json()
    ) as { threadId: string };

    const prefsPayload: ModelDomainPreferences = {
      customOrder: { frontend: ["gemini-4-neon", "claude-fable-5-2"] },
      scoreDeltas: { "gemini-4-neon": { frontend: 5 } },
      updatedAt: Date.now(),
    };
    const savePrefsRes = await fetch(`${srv.baseUrl}/api/model-lab/domain-prefs`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ modelDomainPrefs: prefsPayload }),
    });
    expect(savePrefsRes.status).toBe(200);
    expect(srv.store.getSnapshot().modelDomainPrefs?.customOrder.frontend?.[0]).toBe("gemini-4-neon");

    const feMsgRes = (
      await (
        await fetch(`${srv.baseUrl}/api/threads/${encodeURIComponent(grpCreated.threadId)}/messages`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ text: "帮我优化这个前端 React 组件的样式排版", recipientRouting: "auto" }),
        })
      ).json()
    ) as { botMessages: Message[] };
    expect(feMsgRes.botMessages[0]?.senderBotId).toBe(bGemini.bot.id);

    // 4) macOS System Permissions & Runtime Environments
    const sysPermRes = await fetch(`${srv.baseUrl}/api/system/permissions`);
    expect(sysPermRes.status).toBe(200);
    const sysPermJson = (await sysPermRes.json()) as {
      ok: boolean;
      permissions: MacPermissionItem[];
      environments: RuntimeEnvironmentStatus[];
    };
    expect(sysPermJson.ok).toBe(true);
    expect(sysPermJson.permissions.map((p) => p.id)).toEqual([
      "full_disk",
      "accessibility",
      "screen_recording",
      "automation",
      "microphone",
      "notifications",
      "folders",
    ]);
    expect(sysPermJson.environments.map((e) => e.id)).toEqual([
      "local_mac",
      "linux_sandbox",
      "background_mac",
    ]);

    const reqPermRes = await fetch(`${srv.baseUrl}/api/system/permissions/request`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ permissionId: "accessibility" }),
    });
    expect(reqPermRes.status).toBe(200);
    expect(((await reqPermRes.json()) as { openedUrl: string }).openedUrl).toContain("Privacy_Accessibility");

    // 5) legacy bot.exclusiveProjectId no longer blocks adding bots to other projects (v0.2.6)
    const projA = (
      await (
        await fetch(`${srv.baseUrl}/api/projects`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name: "Proj A", botIds: [bClaude.bot.id, bGemini.bot.id] }),
        })
      ).json()
    ) as { project: Project };
    const projB = (
      await (
        await fetch(`${srv.baseUrl}/api/projects`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name: "Proj B", botIds: [bClaude.bot.id] }),
        })
      ).json()
    ) as { project: Project };

    await fetch(`${srv.baseUrl}/api/bots/${bClaude.bot.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ exclusiveProjectId: projA.project.id }),
    });
    let snapAfterExcl: AppBootstrapSnapshot = srv.store.getSnapshot();
    expect(snapAfterExcl.projects.find((p) => p.id === projA.project.id)?.botIds).toContain(bClaude.bot.id);
    expect(snapAfterExcl.projects.find((p) => p.id === projB.project.id)?.botIds).toContain(bClaude.bot.id);

    // Adding a bot with legacy exclusiveProjectId to Proj B via patchProject succeeds freely
    await fetch(`${srv.baseUrl}/api/projects/${projB.project.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ botIds: [bClaude.bot.id, bGemini.bot.id] }),
    });
    snapAfterExcl = srv.store.getSnapshot();
    expect(snapAfterExcl.projects.find((p) => p.id === projB.project.id)?.botIds).toEqual([bClaude.bot.id, bGemini.bot.id]);
    expect(snapAfterExcl.projects.find((p) => p.id === projA.project.id)?.botIds).toContain(bClaude.bot.id);
  });

  it("supports custom account names for default and added engine accounts via PATCH /api/ai/accounts/:accountId and parses Antigravity Gemini/Claude sub-pools", async () => {
    const initialRes = await fetch(`${srv.baseUrl}/api/engines/status`);
    expect(initialRes.status).toBe(200);
    const initialJson = (await initialRes.json()) as { engines: EngineAccountStatus[] };
    const claudeInit = initialJson.engines.find((e) => e.engine === "claude")!;
    expect(claudeInit.accountName).toBe("Claude 默认账号");
    expect(claudeInit.accounts?.[0]?.label).toBe("Claude 默认账号");
    expect(claudeInit.accounts?.[0]?.active).toBe(true);
    expect(claudeInit.accounts?.[0]?.isDefault).toBe(true);

    // Rename default Claude account using default:claude syntax
    const renameDefaultRes = await fetch(`${srv.baseUrl}/api/ai/accounts/${encodeURIComponent("default:claude")}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ label: "个人主号 Claude Max" }),
    });
    expect(renameDefaultRes.status).toBe(200);
    const renameDefaultJson = (await renameDefaultRes.json()) as {
      ok: boolean;
      accountId: string;
      label: string;
      engines: EngineAccountStatus[];
    };
    expect(renameDefaultJson.ok).toBe(true);
    expect(renameDefaultJson.accountId).toBe("default_claude");
    expect(renameDefaultJson.label).toBe("个人主号 Claude Max");
    const claudeAfter = renameDefaultJson.engines.find((e) => e.engine === "claude")!;
    expect(claudeAfter.accountName).toBe("个人主号 Claude Max");
    expect(claudeAfter.accounts?.[0]?.label).toBe("个人主号 Claude Max");

    // Rename default Codex account using default_codex syntax
    const renameCodexRes = await fetch(`${srv.baseUrl}/api/ai/accounts/default_codex`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ label: "团队 Codex Pro" }),
    });
    expect(renameCodexRes.status).toBe(200);
    const renameCodexJson = (await renameCodexRes.json()) as { ok: boolean; engines: EngineAccountStatus[] };
    expect(renameCodexJson.engines.find((e) => e.engine === "codex")?.accountName).toBe("团队 Codex Pro");

    // Add a custom account and rename it
    const addRes = await fetch(`${srv.baseUrl}/api/engines/accounts`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ engine: "claude", label: "备用号 A", apiKey: "sk-ant-test-123" }),
    });
    expect(addRes.status).toBe(200);
    const addJson = (await addRes.json()) as { ok: boolean; account: { id: string } };
    const addedId = addJson.account.id;

    const renameAddedRes = await fetch(`${srv.baseUrl}/api/ai/accounts/${encodeURIComponent(addedId)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ label: "公司工作号" }),
    });
    expect(renameAddedRes.status).toBe(200);
    const renameAddedJson = (await renameAddedRes.json()) as { ok: boolean; engines: EngineAccountStatus[] };
    const addedAfter = renameAddedJson.engines
      .find((e) => e.engine === "claude")
      ?.accounts?.find((a) => a.id === addedId);
    expect(addedAfter?.label).toBe("公司工作号");

    // Validation errors: empty label -> 400, unknown account -> 404
    const emptyRes = await fetch(`${srv.baseUrl}/api/ai/accounts/default:claude`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ label: "   " }),
    });
    expect(emptyRes.status).toBe(400);

    const notFoundRes = await fetch(`${srv.baseUrl}/api/ai/accounts/acc_nonexistent`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ label: "测试" }),
    });
    expect(notFoundRes.status).toBe(404);

    // Antigravity agy /usage JSON parses both Gemini and Claude sub-pools
    const agyParsed = parseAgyUsageCommandJson(
      JSON.stringify({
        status: "SUCCESS",
        command: {
          name: "usage",
          data: {
            groups: [
              {
                name: "Gemini Models",
                buckets: [
                  { id: "gemini-5h", window: "5h", remaining_fraction: 0.94, reset_time: "2026-12-03T07:52:35Z" },
                  { id: "gemini-weekly", window: "weekly", remaining_fraction: 0.74, reset_time: "2026-12-08T06:09:10Z" },
                ],
              },
              {
                name: "Claude and GPT models",
                buckets: [
                  { id: "3p-5h", window: "5h", remaining_fraction: 0.88, reset_time: "1970-01-01T00:00:00Z" },
                  { id: "3p-weekly", window: "weekly", remaining_fraction: 0.65, reset_time: "1970-01-01T00:00:00Z" },
                ],
              },
            ],
          },
        },
      }),
    );
    expect(agyParsed).toMatchObject({
      fiveHourAvailable: true,
      fiveHourLeftPct: 94,
      sevenDayAvailable: true,
      sevenDayLeftPct: 74,
    });
    expect(agyParsed?.modelQuotas).toEqual([
      { name: "Gemini (5h)", leftPct: 94, resetsAt: "2026-12-03T07:52:35.000Z" },
      { name: "Gemini (7天)", leftPct: 74, resetsAt: "2026-12-08T06:09:10.000Z" },
      { name: "Claude (5h)", leftPct: 88, resetsAt: null },
      { name: "Claude (7天)", leftPct: 65, resetsAt: null },
    ]);
  });

  it("supports all 8 official platforms, API-price base tiering, upward competition routing, OpenAI-compat execution, and billing metadata", async () => {
    // 1) All 13 official vendors & alias normalization + dedicated engine mapping (never lumped under OpenAI)
    expect(Array.from(SUPPORTED_VENDORS).sort()).toEqual([
      "Alibaba",
      "Anthropic",
      "ByteDance",
      "DeepSeek",
      "Google",
      "MiniMax",
      "Moonshot",
      "Muse",
      "OpenAI",
      "StepFun",
      "Tencent",
      "Zhipu",
      "xAI",
    ]);
    expect(normalizeVendorName("Moonshot AI")).toBe("Moonshot");
    expect(normalizeVendorName("Zhipu AI")).toBe("Zhipu");
    expect(normalizeVendorName("Z.ai")).toBe("Zhipu");
    expect(normalizeVendorName("Alibaba Cloud")).toBe("Alibaba");
    expect(normalizeVendorName("Qwen")).toBe("Alibaba");
    expect(normalizeVendorName("xAI")).toBe("xAI");

    expect(inferVendorAndEngine("grok-4-7", "Grok 4.7", "xAI")).toEqual({ vendor: "xAI", engine: "grok" });
    expect(inferVendorAndEngine("deepseek-v4-pro", "DeepSeek V4 Pro", "DeepSeek")).toEqual({ vendor: "DeepSeek", engine: "deepseek" });
    expect(inferVendorAndEngine("kimi-k3-1-pro", "Kimi K3.1 Pro", "Moonshot AI")).toEqual({ vendor: "Moonshot", engine: "kimi" });
    expect(inferVendorAndEngine("qwen4-max", "Qwen4 Max", "Alibaba Cloud")).toEqual({ vendor: "Alibaba", engine: "qwen" });
    expect(inferVendorAndEngine("glm-5-3", "GLM-5.3", "Z.ai")).toEqual({ vendor: "Zhipu", engine: "glm" });

    // 2) Base price tiering for all anchor models + pure price thresholds
    expect(deriveModelPriceTier("claude-fable-5-2", 0.5)).toBe("flagship");
    expect(deriveModelPriceTier("gpt-6.2-astra", 0.5)).toBe("flagship");
    expect(deriveModelPriceTier("gpt-6-astra", 1.0)).toBe("flagship");

    expect(deriveModelPriceTier("gemini-4-carbon", 0.5)).toBe("sub_flagship");
    expect(deriveModelPriceTier("gemini-4-argon", 0.5)).toBe("sub_flagship");
    expect(deriveModelPriceTier("claude-opus-5-5", 0.5)).toBe("sub_flagship");
    expect(deriveModelPriceTier("grok-4-7", 0.5)).toBe("sub_flagship");

    expect(deriveModelPriceTier("gpt-6.2-sol", 50)).toBe("mainstream");
    expect(deriveModelPriceTier("gemini-4-neon", 50)).toBe("mainstream");
    expect(deriveModelPriceTier("claude-sonnet-5-5", 50)).toBe("mainstream");
    expect(deriveModelPriceTier("kimi-k3-1-pro", 50)).toBe("mainstream");
    expect(deriveModelPriceTier("qwen4-max", 50)).toBe("mainstream");
    expect(deriveModelPriceTier("glm-5-3", 50)).toBe("mainstream");
    expect(deriveModelPriceTier("deepseek-v4-pro", 50)).toBe("mainstream");

    expect(deriveModelPriceTier("gemini-4-hydrogen", 50)).toBe("value");
    expect(deriveModelPriceTier("gpt-6.1-terra", 50)).toBe("value");
    expect(deriveModelPriceTier("gpt-6-luna", 50)).toBe("value");
    expect(deriveModelPriceTier("claude-haiku-5-5", 50)).toBe("value");
    expect(deriveModelPriceTier("grok-4-7-mini", 6.0)).toBe("value");
    expect(deriveModelPriceTier("kimi-k3-flash", 2.4)).toBe("value");
    expect(deriveModelPriceTier("glm-5-3-flash", 2.2)).toBe("value");
    expect(deriveModelPriceTier("deepseek-v4-lite", 2.0)).toBe("value");
    expect(deriveModelPriceTier("qwen4-flash", 2.5)).toBe("value");

    // Non-anchor models follow exact blended price thresholds: >=12, >=5, >=1.5, <1.5
    expect(deriveModelPriceTier("custom-model-ultra", 12)).toBe("flagship");
    expect(deriveModelPriceTier("custom-model-plus", 11.99)).toBe("sub_flagship");
    expect(deriveModelPriceTier("custom-model-plus", 5)).toBe("sub_flagship");
    expect(deriveModelPriceTier("custom-model-std", 4.99)).toBe("mainstream");
    expect(deriveModelPriceTier("custom-model-std", 1.5)).toBe("mainstream");
    expect(deriveModelPriceTier("custom-model-budget", 1.49)).toBe("value");

    // 3) Upward Competition Rule matrix
    expect(canModelCompeteInTier("flagship", "flagship")).toBe(true);
    expect(canModelCompeteInTier("flagship", "sub_flagship")).toBe(false);
    expect(canModelCompeteInTier("flagship", "mainstream")).toBe(false);
    expect(canModelCompeteInTier("flagship", "value")).toBe(false);

    expect(canModelCompeteInTier("sub_flagship", "flagship")).toBe(true);
    expect(canModelCompeteInTier("sub_flagship", "sub_flagship")).toBe(true);
    expect(canModelCompeteInTier("sub_flagship", "mainstream")).toBe(false);
    expect(canModelCompeteInTier("sub_flagship", "value")).toBe(false);

    expect(canModelCompeteInTier("mainstream", "flagship")).toBe(true);
    expect(canModelCompeteInTier("mainstream", "sub_flagship")).toBe(true);
    expect(canModelCompeteInTier("mainstream", "mainstream")).toBe(true);
    expect(canModelCompeteInTier("mainstream", "value")).toBe(false);

    expect(canModelCompeteInTier("value", "flagship")).toBe(true);
    expect(canModelCompeteInTier("value", "sub_flagship")).toBe(true);
    expect(canModelCompeteInTier("value", "mainstream")).toBe(true);
    expect(canModelCompeteInTier("value", "value")).toBe(true);

    // 4) Default tier routing strictly enforces upward competition across all 6 domains
    const routing = buildDefaultModelTierRouting();
    const defFlagship = routing.domains.default!.flagship!.map((s) => s.model);
    const defSubFlagship = routing.domains.default!.sub_flagship!.map((s) => s.model);
    const defMainstream = routing.domains.default!.mainstream!.map((s) => s.model);
    const defValue = routing.domains.default!.value!.map((s) => s.model);

    // Claude Fable 5.2 (flagship, AA 65) ONLY in flagship
    expect(defFlagship[0]).toBe("claude-fable-5-2");
    expect(defSubFlagship).not.toContain("claude-fable-5-2");
    expect(defMainstream).not.toContain("claude-fable-5-2");
    expect(defValue).not.toContain("claude-fable-5-2");

    // Gemini 4 Neon (mainstream, AA 62) & GPT-6.2 Sol (mainstream, AA 57) compete upward, never invade value
    expect(defFlagship).toContain("gemini-4-neon");
    expect(defSubFlagship[0]).toBe("gemini-4-neon");
    expect(defSubFlagship).toContain("gpt-6.2-sol");
    expect(defMainstream).toContain("gemini-4-neon");
    expect(defMainstream).toContain("gpt-6.2-sol");
    expect(defValue).not.toContain("gemini-4-neon");
    expect(defValue).not.toContain("gpt-6.2-sol");

    // Every slot in every (domain, tier) respects canModelCompeteInTier
    for (const dom of ["default", "frontend", "backend", "mobile", "debug", "docs"] as const) {
      for (const tier of ["flagship", "sub_flagship", "mainstream", "value"] as const) {
        const slots = routing.domains[dom]?.[tier] ?? [];
        expect(slots.length).toBeGreaterThan(0);
        for (const slot of slots) {
          const baseTier = deriveModelPriceTier(slot.model);
          expect(canModelCompeteInTier(baseTier, tier)).toBe(true);
        }
      }
    }

    // resolveTopModelsForTier("value") never pulls flagship/sub_flagship/mainstream models
    const valueTop3 = resolveTopModelsForTier(srv.store, "default", "value", 3);
    expect(valueTop3).toHaveLength(3);
    for (const slot of valueTop3) {
      expect(deriveModelPriceTier(slot.model)).toBe("value");
    }

    // 5) AA live JSON sync parses 8 vendors, extracts blended & (3*in+out)/4 pricing, and sets priceTier on every model
    const mockAaJsonServer = http.createServer((_req, res) => {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          data: [
            {
              slug: "grok-4-7",
              name: "Grok 4.7 Max",
              model_creator: { name: "xAI" },
              evaluations: { artificial_analysis_intelligence_index: 58 },
              pricing: { price_1m_blended_3_to_1: 6.0 },
            },
            {
              slug: "kimi-k3-1-pro",
              name: "Kimi K3.1 Pro",
              model_creator: { name: "Moonshot AI" },
              evaluations: { artificial_analysis_intelligence_index: 54 },
              pricing: { price_1m_input_tokens: 2.0, price_1m_output_tokens: 4.0 },
            },
            {
              slug: "glm-5-3",
              name: "GLM-5.3",
              model_creator: { name: "Z.ai" },
              evaluations: { artificial_analysis_intelligence_index: 52 },
              pricing: { price_1m_blended_3_to_1: 2.2 },
            },
            {
              slug: "deepseek-v4-pro",
              name: "DeepSeek V4 Pro",
              model_creator: { name: "DeepSeek" },
              evaluations: { artificial_analysis_intelligence_index: 56 },
              pricing: { price_1m_blended_3_to_1: 2.0 },
            },
          ],
        }),
      );
    });
    await new Promise<void>((r) => mockAaJsonServer.listen(0, "127.0.0.1", () => r()));
    const aaJsonPort = (mockAaJsonServer.address() as AddressInfo).port;
    const prevAaUrl = process.env.THREE_PACE_AA_API_URL;
    process.env.THREE_PACE_AA_API_URL = `http://127.0.0.1:${aaJsonPort}/api/v2/language/models/free`;
    try {
      const syncRes = await fetch(`${srv.baseUrl}/api/model-lab/sync-aa`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
      expect(syncRes.status).toBe(200);
      const syncJson = (await syncRes.json()) as { ok: boolean; models: ModelBenchmarkEntry[] };
      const grok = syncJson.models.find((m) => m.model === "grok-4-7")!;
      const kimi = syncJson.models.find((m) => m.model === "kimi-k3-1-pro")!;
      const glm = syncJson.models.find((m) => m.model === "glm-5-3")!;
      const ds = syncJson.models.find((m) => m.model === "deepseek-v4-pro")!;
      expect(grok).toMatchObject({ vendor: "xAI", engine: "grok", pricePer1MUsd: 6, priceTier: "sub_flagship" });
      expect(kimi).toMatchObject({ vendor: "Moonshot", engine: "kimi", pricePer1MUsd: 2.5, priceTier: "mainstream" });
      expect(glm).toMatchObject({ vendor: "Zhipu", engine: "glm", pricePer1MUsd: 2.2, priceTier: "mainstream" });
      expect(ds).toMatchObject({ vendor: "DeepSeek", engine: "deepseek", pricePer1MUsd: 2, priceTier: "mainstream" });
      expect(syncJson.models.every((m) => Boolean(m.priceTier))).toBe(true);
    } finally {
      if (prevAaUrl === undefined) delete process.env.THREE_PACE_AA_API_URL;
      else process.env.THREE_PACE_AA_API_URL = prevAaUrl;
      await new Promise<void>((r) => mockAaJsonServer.close(() => r()));
    }

    // 6) OpenAI-compatible platform registration, isolated API credentials & streaming execution
    const initialStatuses = getEngineStatuses(tmpDir);
    expect(initialStatuses.find((e) => e.engine === "grok")).toMatchObject({
      label: "Grok (xAI)",
      baseUrl: "https://api.x.ai/v1",
      defaultModel: "grok-4-7",
    });
    expect(initialStatuses.find((e) => e.engine === "deepseek")).toMatchObject({
      label: "DeepSeek",
      baseUrl: "https://api.deepseek.com/v1",
      defaultModel: "deepseek-v4-pro",
    });
    expect(initialStatuses.find((e) => e.engine === "kimi")).toMatchObject({
      label: "Kimi (Moonshot)",
      baseUrl: "https://api.moonshot.cn/v1",
      defaultModel: "kimi-k3-1-pro",
    });
    expect(initialStatuses.find((e) => e.engine === "qwen")).toMatchObject({
      label: "Qwen (通义千问)",
      baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
      defaultModel: "qwen4-max",
    });
    expect(initialStatuses.find((e) => e.engine === "glm")).toMatchObject({
      label: "GLM (智谱)",
      baseUrl: "https://open.bigmodel.cn/api/paas/v4",
      defaultModel: "glm-5-3",
    });

    // Save OpenAI key only — dedicated compat engines must NOT inherit OpenAI's API key!
    saveEngineConfig(tmpDir, { engine: "openai", apiKey: "sk-openai-only" });
    expect(resolveApiCredentials(tmpDir, "grok")).toBeNull();
    expect(resolveApiCredentials(tmpDir, "deepseek")).toBeNull();

    // Configure DeepSeek with mock OpenAI-compat SSE server and stream through runOpenAiCompatEngineStream
    let seenAuth = "";
    let seenModel = "";
    const mockCompatServer = http.createServer((req, res) => {
      seenAuth = String(req.headers.authorization ?? "");
      let raw = "";
      req.on("data", (chunk) => {
        raw += String(chunk);
      });
      req.on("end", () => {
        const parsed = JSON.parse(raw) as { model?: string };
        seenModel = parsed.model ?? "";
        res.writeHead(200, { "Content-Type": "text/event-stream" });
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: "Hello " } }] })}\n\n`);
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: "DeepSeek!" } }] })}\n\n`);
        res.write("data: [DONE]\n\n");
        res.end();
      });
    });
    await new Promise<void>((r) => mockCompatServer.listen(0, "127.0.0.1", () => r()));
    const compatPort = (mockCompatServer.address() as AddressInfo).port;
    try {
      saveEngineConfig(tmpDir, {
        engine: "deepseek",
        apiKey: "sk-deepseek-test",
        baseUrl: `http://127.0.0.1:${compatPort}/v1`,
        defaultModel: "deepseek-v4-pro",
        renewalDay: 15,
        monthlyCostUsd: 20,
        currency: "USD",
        billingCycle: "monthly",
      });
      const creds = resolveApiCredentials(tmpDir, "deepseek")!;
      expect(creds).toEqual({
        apiKey: "sk-deepseek-test",
        baseUrl: `http://127.0.0.1:${compatPort}/v1`,
        model: "deepseek-v4-pro",
      });
      const chunks: string[] = [];
      const out = await runOpenAiCompatEngineStream(
        "deepseek",
        creds,
        "You are helpful.",
        "Say hi",
        new AbortController().signal,
        (c) => chunks.push(c),
      );
      expect(out).toBe("Hello DeepSeek!");
      expect(chunks).toEqual(["Hello ", "DeepSeek!"]);
      expect(seenAuth).toBe("Bearer sk-deepseek-test");
      expect(seenModel).toBe("deepseek-v4-pro");
    } finally {
      await new Promise<void>((r) => mockCompatServer.close(() => r()));
    }

    // 7) Account billing metadata persistence on both default and custom accounts
    const dsStatus = getEngineStatuses(tmpDir).find((e) => e.engine === "deepseek")!;
    const dsDefaultAcc = dsStatus.accounts!.find((a) => a.id === "default_deepseek")!;
    expect(dsDefaultAcc).toMatchObject({
      renewalDay: 15,
      monthlyCostUsd: 20,
      currency: "USD",
      billingCycle: "monthly",
    });

    const createdAcc = addEngineAccount(tmpDir, {
      engine: "claude",
      label: "Claude Max Team",
      renewalDay: 28,
      monthlyCostUsd: 200,
      currency: "usd",
      billingCycle: "monthly",
    });
    expect(createdAcc.account).toMatchObject({
      label: "Claude Max Team",
      renewalDay: 28,
      monthlyCostUsd: 200,
      currency: "USD",
      billingCycle: "monthly",
    });

    const updatedAcc = updateEngineAccount(tmpDir, createdAcc.account.id, {
      renewalDay: 5,
      monthlyCostUsd: 100,
      currency: "CNY",
      billingCycle: "yearly",
    });
    expect(updatedAcc.account).toMatchObject({
      renewalDay: 5,
      monthlyCostUsd: 100,
      currency: "CNY",
      billingCycle: "yearly",
    });
    const reloadedClaudeAcc = getEngineStatuses(tmpDir)
      .find((e) => e.engine === "claude")!
      .accounts!.find((a) => a.id === createdAcc.account.id)!;
    expect(reloadedClaudeAcc).toMatchObject({
      renewalDay: 5,
      monthlyCostUsd: 100,
      currency: "CNY",
      billingCycle: "yearly",
    });
  });
});
