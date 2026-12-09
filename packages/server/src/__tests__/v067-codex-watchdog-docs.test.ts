import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Bot, DocItem, Message, TaskLineItem } from "@3pace/shared";
import { afterEach, describe, expect, it } from "vitest";
import { startThreePaceServer, type RunningThreePaceServer } from "../index.ts";
import {
  buildSplitPromptContext,
  CODEX_EXECUTION_IRON_RULE,
  detectCodexEarlyExit,
} from "../ai/runner.ts";
import type { UsageHeatmapExtendedResponse } from "../runtime/usage-heatmap.ts";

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

describe("v0.6.7 Track 2: Slim Docs API, Codex Anti-Early-Exit Watchdog, and 3pace-Only Usage Heatmap", () => {
  it("1. GET /api/docs?slim=1 strips heavy content/sheets while GET /api/docs/:id returns full body", async () => {
    const srv = await startIsolatedServer("3pace-v067-docs-");
    const bigContent = "A".repeat(120_000);
    const now = Date.now();

    srv.store.mutate("seed_heavy_docs", (snap) => {
      const mdDoc: DocItem = {
        id: "doc_heavy_md",
        title: "Large Architecture Spec",
        kind: "doc",
        ownerId: snap.me.id,
        ownerName: snap.me.name,
        category: "specs",
        parentId: null,
        projectId: "proj_alpha",
        visibility: "private",
        grants: [],
        content: bigContent,
        createdBy: "person",
        createdAt: now,
        updatedAt: now,
      };
      const sheetDoc: DocItem = {
        id: "doc_heavy_sheet",
        title: "Metrics Sheet",
        kind: "sheet",
        ownerId: snap.me.id,
        ownerName: snap.me.name,
        category: "data",
        parentId: null,
        projectId: "proj_alpha",
        visibility: "private",
        grants: [],
        content: "sheet-summary-body".repeat(2000),
        sheets: [
          {
            id: "sh_1",
            title: "Q4",
            frozenRows: 1,
            frozenCols: 0,
            colWidths: [140, 120],
            rows: Array.from({ length: 100 }, (_, i) => [{ raw: `Row ${i}` }, { raw: String(i * 10) }]),
          },
        ],
        createdBy: "person",
        createdAt: now,
        updatedAt: now,
      };
      snap.docs.push(mdDoc, sheetDoc);
    });

    // Slim list endpoint
    const slimRes = await fetch(`${srv.baseUrl}/api/docs?slim=1`);
    expect(slimRes.status).toBe(200);
    const slimJson = (await slimRes.json()) as { ok: boolean; slim: boolean; docs: DocItem[] };
    expect(slimJson.ok).toBe(true);
    expect(slimJson.slim).toBe(true);
    const slimMd = slimJson.docs.find((d) => d.id === "doc_heavy_md");
    const slimSheet = slimJson.docs.find((d) => d.id === "doc_heavy_sheet");
    expect(slimMd).toBeDefined();
    expect(slimMd?.title).toBe("Large Architecture Spec");
    expect(slimMd?.projectId).toBe("proj_alpha");
    expect(slimMd?.content).toBe("");
    expect(slimSheet).toBeDefined();
    expect(slimSheet?.content).toBe("");
    expect(slimSheet?.sheets).toBeUndefined();

    // Bootstrap slim endpoint also keeps docs slim
    const bootRes = await fetch(`${srv.baseUrl}/api/bootstrap?slim=1`);
    expect(bootRes.status).toBe(200);
    const bootJson = (await bootRes.json()) as { docs: DocItem[] };
    const bootSheet = bootJson.docs.find((d) => d.id === "doc_heavy_sheet");
    expect(bootSheet?.content).toBe("");
    expect(bootSheet?.sheets).toBeUndefined();

    // Full single-doc endpoint returns full content and sheets
    const fullMdRes = await fetch(`${srv.baseUrl}/api/docs/doc_heavy_md`);
    expect(fullMdRes.status).toBe(200);
    const fullMdJson = (await fullMdRes.json()) as { ok: boolean; doc: DocItem };
    expect(fullMdJson.ok).toBe(true);
    expect(fullMdJson.doc.content.length).toBe(120_000);

    const fullSheetRes = await fetch(`${srv.baseUrl}/api/docs/doc_heavy_sheet`);
    expect(fullSheetRes.status).toBe(200);
    const fullSheetJson = (await fullSheetRes.json()) as { ok: boolean; doc: DocItem };
    expect(fullSheetJson.ok).toBe(true);
    expect(fullSheetJson.doc.sheets?.length).toBe(1);
    expect(fullSheetJson.doc.sheets?.[0]?.rows.length).toBe(100);

    // 404 for unknown doc
    const missingRes = await fetch(`${srv.baseUrl}/api/docs/doc_does_not_exist`);
    expect(missingRes.status).toBe(404);
  });

  it("2. detectCodexEarlyExit accurately catches pending steps, handoff phrasing, and missing verification without false positives", () => {
    const now = Date.now();
    const baseTaskLine: TaskLineItem = {
      id: "tl_codex_1",
      threadId: "thr_1",
      title: "Implement feature",
      leadBotId: "bot_codex",
      status: "running",
      steps: [
        { id: "sync_step_1", title: "Edit routes", status: "done" },
        { id: "sync_step_2", title: "Add tests", status: "pending" },
      ],
      subagents: [],
      createdAt: now,
      updatedAt: now,
    };

    // (a) Pending synced steps
    const pendingRes = detectCodexEarlyExit({
      finalText: "I edited routes.ts.",
      taskLine: baseTaskLine,
    });
    expect(pendingRes.shouldContinue).toBe(true);
    expect(pendingRes.reason).toBe("pending_steps");

    // (b) Early-exit handoff phrasing (ZH & EN)
    const zhHandoff = detectCodexEarlyExit({
      finalText: "我已经完成了第一部分的修改，要不要我继续完成剩下的测试？",
    });
    expect(zhHandoff.shouldContinue).toBe(true);
    expect(zhHandoff.reason).toBe("early_exit_phrasing");

    const enHandoff = detectCodexEarlyExit({
      finalText: "I updated the API handler. Would you like me to continue with the unit tests?",
    });
    expect(enHandoff.shouldContinue).toBe(true);
    expect(enHandoff.reason).toBe("early_exit_phrasing");

    // (c) Missing verification when verifyOnComplete / verification module is active
    const missingVerify = detectCodexEarlyExit({
      finalText: "All code changes are complete.",
      verifyOnComplete: true,
      toolCalls: [{ id: "tc_1", name: "edit_file", summary: "Edited routes.ts", status: "done", startedAt: now }],
    });
    expect(missingVerify.shouldContinue).toBe(true);
    expect(missingVerify.reason).toBe("missing_verification");

    // Passes when verification command ran
    const verifiedOk = detectCodexEarlyExit({
      finalText: "All code changes are complete and tests pass.",
      verifyOnComplete: true,
      toolCalls: [
        { id: "tc_1", name: "edit_file", summary: "Edited routes.ts", status: "done", startedAt: now },
        { id: "tc_2", name: "bash", summary: "npx vitest run", status: "done", startedAt: now },
      ],
    });
    expect(verifiedOk.shouldContinue).toBe(false);
    expect(verifiedOk.reason).toBeNull();

    // No false positive on normal completed answers with all steps done
    const completedTaskLine: TaskLineItem = {
      ...baseTaskLine,
      steps: [
        { id: "sync_step_1", title: "Edit routes", status: "done" },
        { id: "sync_step_2", title: "Add tests", status: "done" },
      ],
    };
    const normalDone = detectCodexEarlyExit({
      finalText: "已完成所有改动并通过全部单元测试（3/3 passed）。",
      taskLine: completedTaskLine,
    });
    expect(normalDone.shouldContinue).toBe(false);
    expect(normalDone.reason).toBeNull();
  });

  it("3. buildSplitPromptContext injects Codex Execution Iron Rule only for codex worker turns", async () => {
    const srv = await startIsolatedServer("3pace-v067-prompt-");
    const snap = srv.store.getSnapshot();
    const codexBot: Bot = {
      ...snap.bots[0]!,
      id: "bot_codex_worker",
      name: "Codex",
      title: "Engineer",
      engine: "codex",
      model: "gpt-5.3-codex",
      systemPrompt: "You are a coding agent.",
      dmThreadId: "thr_codex_dm",
      busy: false,
    };
    const claudeBot: Bot = { ...codexBot, id: "bot_claude_worker", engine: "claude", model: "claude-sonnet-4-6" };

    const workerCtx = buildSplitPromptContext(snap, "thr_codex_dm", codexBot, false, null, srv.store, undefined, "fix bug", {
      sessionRole: "worker",
      readOnly: false,
    });
    expect(workerCtx.systemPrompt).toContain(CODEX_EXECUTION_IRON_RULE);

    const frontCtx = buildSplitPromptContext(snap, "thr_codex_dm", codexBot, false, null, srv.store, undefined, "status?", {
      sessionRole: "front",
      readOnly: true,
    });
    expect(frontCtx.systemPrompt).not.toContain(CODEX_EXECUTION_IRON_RULE);

    const readOnlyCtx = buildSplitPromptContext(snap, "thr_codex_dm", codexBot, false, null, srv.store, undefined, "discuss", {
      sessionRole: "worker",
      readOnly: true,
    });
    expect(readOnlyCtx.systemPrompt).not.toContain(CODEX_EXECUTION_IRON_RULE);

    const claudeCtx = buildSplitPromptContext(snap, "thr_codex_dm", claudeBot, false, null, srv.store, undefined, "fix bug", {
      sessionRole: "worker",
      readOnly: false,
    });
    expect(claudeCtx.systemPrompt).not.toContain(CODEX_EXECUTION_IRON_RULE);
  });

  it("4. GET /api/usage/heatmap?scope=3pace returns strict 3pace-only modelShares, connectedModels, and supports botId filter", async () => {
    const srv = await startIsolatedServer("3pace-v067-heatmap-");
    const now = Date.now();

    srv.store.mutate("seed_3pace_usage", (snap) => {
      const templateBot = snap.bots[0]!;
      const botA: Bot = {
        ...templateBot,
        id: "bot_usage_claude",
        name: "ClaudeBot",
        title: "Architect",
        engine: "claude",
        model: "claude-sonnet-4-6",
        systemPrompt: "hi",
        dmThreadId: "thr_usage_a",
        busy: false,
      };
      const botB: Bot = {
        ...templateBot,
        id: "bot_usage_codex",
        name: "CodexBot",
        title: "Builder",
        engine: "codex",
        model: "gpt-5.3-codex",
        systemPrompt: "hi",
        dmThreadId: "thr_usage_b",
        busy: false,
      };
      snap.bots.push(botA, botB);

      const msgA: Message & {
        usage?: {
          inputTokens: number;
          outputTokens: number;
          cacheReadTokens: number;
          cacheCreationTokens: number;
          cacheHitRatio: number;
        };
      } = {
        id: "msg_usage_1",
        threadId: "thr_usage_a",
        role: "bot",
        kind: "text",
        senderBotId: botA.id,
        senderName: botA.name,
        text: "Architecture review complete.",
        createdAt: now,
        usage: {
          inputTokens: 600,
          outputTokens: 400,
          cacheReadTokens: 0,
          cacheCreationTokens: 0,
          cacheHitRatio: 0,
        },
      };
      const msgB: Message & {
        usage?: {
          inputTokens: number;
          outputTokens: number;
          cacheReadTokens: number;
          cacheCreationTokens: number;
          cacheHitRatio: number;
        };
      } = {
        id: "msg_usage_2",
        threadId: "thr_usage_b",
        role: "bot",
        kind: "text",
        senderBotId: botB.id,
        senderName: botB.name,
        text: "Implementation complete.",
        createdAt: now,
        usage: {
          inputTokens: 2000,
          outputTokens: 1000,
          cacheReadTokens: 0,
          cacheCreationTokens: 0,
          cacheHitRatio: 0,
        },
      };
      snap.messagesByThread["thr_usage_a"] = [msgA];
      snap.messagesByThread["thr_usage_b"] = [msgB];
    });

    // Global 3pace-only scope (must NOT pull external CLI logs)
    const res = await fetch(`${srv.baseUrl}/api/usage/heatmap?scope=3pace&days=30`);
    expect(res.status).toBe(200);
    const data = (await res.json()) as UsageHeatmapExtendedResponse;
    expect(data.ok).toBe(true);
    expect(data.scope).toBe("3pace");
    expect(data.summary.totalTokens).toBe(4000);
    expect(data.summary.totalTurns).toBe(2);
    expect(Array.isArray(data.modelShares)).toBe(true);
    expect(data.modelShares.length).toBe(2);
    expect(data.modelShares[0]).toEqual({
      model: "gpt-5.3-codex",
      engine: "codex",
      tokens: 3000,
      pct: 75,
      messages: 1,
    });
    expect(data.modelShares[1]).toEqual({
      model: "claude-sonnet-4-6",
      engine: "claude",
      tokens: 1000,
      pct: 25,
      messages: 1,
    });
    expect(Array.isArray(data.connectedModels)).toBe(true);
    expect(data.connectedModels.some((m) => m.id === "gpt-5.3-codex" && m.engine === "codex")).toBe(true);
    expect(data.connectedModels.some((m) => m.id === "claude-sonnet-4-6" && m.engine === "claude")).toBe(true);

    // Filtered by botId
    const botRes = await fetch(`${srv.baseUrl}/api/usage/heatmap?scope=3pace&days=30&botId=bot_usage_claude`);
    expect(botRes.status).toBe(200);
    const botData = (await botRes.json()) as UsageHeatmapExtendedResponse;
    expect(botData.ok).toBe(true);
    expect(botData.botId).toBe("bot_usage_claude");
    expect(botData.summary.totalTokens).toBe(1000);
    expect(botData.summary.totalTurns).toBe(1);
    expect(botData.modelShares).toEqual([
      {
        model: "claude-sonnet-4-6",
        engine: "claude",
        tokens: 1000,
        pct: 100,
        messages: 1,
      },
    ]);
  });
});
