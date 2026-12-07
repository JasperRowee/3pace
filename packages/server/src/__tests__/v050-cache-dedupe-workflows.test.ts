import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildSplitPromptContext, shouldEnforceWorkflowEngine } from "../ai/runner.ts";
import {
  dedupeRepeatedFinalText,
  extractTokenUsageFromRecord,
  mergeStreamTextChunk,
} from "../ai/stream-exec.ts";
import {
  type P2pRemoteWakeupPayload,
  pickMessageForBot,
  registerP2pWakeupPusher,
} from "../chat-engine.ts";
import { type RunningThreePaceServer, startThreePaceServer } from "../index.ts";
import { P2pSyncCoordinator } from "../p2p/sync.ts";
import { listWorkflowNets } from "../runtime/workflow-net.ts";

describe("v0.5.0 Server Core: Prompt Cache, Telemetry, Dedupe, 8 Workflows, Silent Wakeup/Greenlight & Remote Bot TTL", () => {
  let tmpDir: string;
  let srv: RunningThreePaceServer;
  let savedDemoSeed: string | undefined;
  let savedTestMode: string | undefined;

  beforeEach(async () => {
    savedDemoSeed = process.env.THREE_PACE_DEMO_SEED;
    savedTestMode = process.env.THREE_PACE_TEST_MODE;
    process.env.THREE_PACE_TEST_MODE = "1";
    process.env.THREE_PACE_DEMO_SEED = "1";
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "3pace-v050-core-"));
    srv = await startThreePaceServer({ port: 0, host: "127.0.0.1", dataDir: tmpDir });
  });

  afterEach(async () => {
    await srv.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
    if (savedDemoSeed === undefined) delete process.env.THREE_PACE_DEMO_SEED;
    else process.env.THREE_PACE_DEMO_SEED = savedDemoSeed;
    if (savedTestMode === undefined) delete process.env.THREE_PACE_TEST_MODE;
    else process.env.THREE_PACE_TEST_MODE = savedTestMode;
  });

  it("1. Prompt Cache Stability + Two-Tier Progressive Disclosure & read_skill MCP/HTTP endpoint", async () => {
    // Seed 8 installed thinking-module skills with large unique markdown playbooks
    const slotSkillMap: Record<string, string> = {};
    const markerBody = "UNIQUE_FULL_PLAYBOOK_BODY_SHOULD_NOT_BE_IN_STATIC_SYSTEM_PROMPT";
    srv.store.mutate("seed_8_thinking_skills", (snap) => {
      const slotDefs = [
        ["架构规划", "skill_arch_plan", "arch-plan", "系统架构拆分与边界设计"],
        ["前端开发", "skill_frontend", "frontend-dev", "React/CSS 组件与交互实现"],
        ["后端开发", "skill_backend", "backend-dev", "HTTP API、SQLite 与并发同步"],
        ["移动端", "skill_mobile", "mobile-dev", "iOS/Android 触控与安全区适配"],
        ["排查调试", "skill_debug", "debug-root", "复现与定位根因的方法论"],
        ["TDD 验收", "skill_tdd", "tdd-verify", "红绿重构测试驱动与回归验证"],
        ["安全审查", "skill_review", "security-review", "代码安全漏洞与边界审计"],
        ["文档写作", "skill_docs", "docs-writer", "清晰技术文档与 ADR 规范"],
      ] as const;

      snap.skills = snap.skills ?? [];
      for (const [slotName, id, slug, description] of slotDefs) {
        slotSkillMap[slotName] = id;
        snap.skills.push({
          id,
          name: slotName,
          slug,
          description,
          contentMd: `# ${slotName}\n\n${markerBody}_${id}\n\n${"Step detail line.\n".repeat(40)}`,
          installed: true,
          version: "1.0.0",
          author: "test",
          source: "local",
          updatedAt: Date.now(),
        } as unknown as NonNullable<typeof snap.skills>[number]);
      }
      snap.thinkingPresets = [
        {
          id: "preset_v050_full",
          name: "Full 8-Slot Preset",
          slotSkillMap,
          updatedAt: Date.now(),
        } as NonNullable<typeof snap.thinkingPresets>[number],
      ];
      snap.activeThinkingPresetId = "preset_v050_full";
      if (snap.groups[0]) {
        snap.groups[0].thinkingPresetId = "preset_v050_full";
      }
    });

    const snap1 = srv.store.getSnapshot();
    const group = snap1.groups[0]!;
    const leadBot = snap1.bots[0]!;

    const splitTurn1 = buildSplitPromptContext(
      snap1,
      group.threadId,
      leadBot,
      true,
      null,
      srv.store,
      undefined,
      "帮我优化 React 前端组件样式与动画布局",
    );

    // Mutate teammate live busy state and use a completely different backend/debug user prompt
    srv.store.mutate("toggle_teammate_busy", (snap) => {
      const other = snap.bots.find((b) => b.id !== leadBot.id);
      if (other) {
        other.busy = true;
        other.currentActivity = "正在跑 SQLite 压测";
      }
    });
    const snap2 = srv.store.getSnapshot();

    const splitTurn2 = buildSplitPromptContext(
      snap2,
      group.threadId,
      leadBot,
      true,
      null,
      srv.store,
      undefined,
      "排查 SQLite 并发事务报错和 P2P sync 延迟问题",
    );

    // 100% byte-identical static systemPrompt across different user prompts & teammate busy changes
    expect(splitTurn1.systemPrompt).toBe(splitTurn2.systemPrompt);
    // Lightweight index present with read_skill instruction
    expect(splitTurn1.systemPrompt).toContain("- [架构规划] (skill_arch_plan):");
    expect(splitTurn1.systemPrompt).toContain("- [后端开发] (skill_backend):");
    expect(splitTurn1.systemPrompt).toContain("read_skill({ skillId })");
    // Full playbook markdown MUST NOT be dumped into static system prompt
    expect(splitTurn1.systemPrompt).not.toContain(markerBody);
    // Live Teammate Statuses MUST stay strictly in dynamicContext, NEVER in systemPrompt
    expect(splitTurn1.systemPrompt).not.toContain("[Live Teammate Statuses]");
    expect(splitTurn2.dynamicContext).toContain("[Live Teammate Statuses]");
    expect(splitTurn2.dynamicContext).toContain("正在跑 SQLite 压测");

    // Verify HTTP endpoint GET /api/internal/skills/:id and /api/skills/:id
    const httpRes = await fetch(`${srv.baseUrl}/api/internal/skills/skill_backend`);
    expect(httpRes.status).toBe(200);
    const httpBody = (await httpRes.json()) as { ok: boolean; id: string; slug: string; contentMd: string };
    expect(httpBody.ok).toBe(true);
    expect(httpBody.id).toBe("skill_backend");
    expect(httpBody.slug).toBe("backend-dev");
    expect(httpBody.contentMd).toContain(`${markerBody}_skill_backend`);

    // Verify MCP read_skill tool works end-to-end
    const mcpPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../ai/collab-mcp-server.mjs");
    const child = spawn(process.execPath, [mcpPath], {
      env: {
        ...process.env,
        THREEPACE_SERVER_URL: srv.baseUrl,
        THREEPACE_THREAD_ID: group.threadId,
        THREEPACE_BOT_ID: leadBot.id,
      },
      stdio: ["pipe", "pipe", "pipe"],
    });

    const responses: Array<Record<string, unknown>> = [];
    let buf = "";
    const waitFor = (count: number) =>
      new Promise<void>((resolve, reject) => {
        const t = setTimeout(() => reject(new Error("MCP timeout")), 6000);
        const check = () => {
          if (responses.length >= count) {
            clearTimeout(t);
            resolve();
          }
        };
        child.stdout.on("data", (chunk: Buffer) => {
          buf += chunk.toString("utf8");
          const lines = buf.split("\n");
          buf = lines.pop() ?? "";
          for (const line of lines) {
            if (line.trim()) {
              responses.push(JSON.parse(line) as Record<string, unknown>);
              check();
            }
          }
        });
        check();
      });

    const done = waitFor(2);
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} })}\n`);
    child.stdin.write(
      `${JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: { name: "read_skill", arguments: { skillId: "skill_tdd" } },
      })}\n`,
    );
    await done;
    child.kill("SIGTERM");

    const callRes = responses.find((r) => r.id === 2) as { result?: { content?: Array<{ text: string }> } };
    const payload = JSON.parse(callRes?.result?.content?.[0]?.text ?? "{}") as {
      ok?: boolean;
      id?: string;
      contentMd?: string;
    };
    expect(payload.ok).toBe(true);
    expect(payload.id).toBe("skill_tdd");
    expect(payload.contentMd).toContain(`${markerBody}_skill_tdd`);
  });

  it("2. extractTokenUsageFromRecord parses all provider cache hit variants including Gemini usageMetadata", () => {
    // Anthropic
    const anthropic = extractTokenUsageFromRecord({
      usage: {
        input_tokens: 200,
        output_tokens: 150,
        cache_read_input_tokens: 1800,
        cache_creation_input_tokens: 0,
      },
    });
    expect(anthropic).toEqual({
      inputTokens: 200,
      outputTokens: 150,
      cacheReadTokens: 1800,
      cacheCreationTokens: 0,
      cacheHitRatio: 0.9,
    });

    // OpenAI Chat Completions (prompt_tokens_details.cached_tokens)
    const openaiChat = extractTokenUsageFromRecord({
      usage: {
        prompt_tokens: 2000,
        completion_tokens: 300,
        prompt_tokens_details: { cached_tokens: 1500 },
      },
    });
    expect(openaiChat).toEqual({
      inputTokens: 2000,
      outputTokens: 300,
      cacheReadTokens: 1500,
      cacheCreationTokens: 0,
      cacheHitRatio: 0.75,
    });

    // OpenAI Responses / Codex (input_tokens_details.cached_tokens & cached_input_tokens)
    const openaiResp = extractTokenUsageFromRecord({
      response: {
        usage: {
          input_tokens: 1000,
          output_tokens: 250,
          input_tokens_details: { cached_tokens: 800 },
        },
      },
    });
    expect(openaiResp?.cacheReadTokens).toBe(800);
    expect(openaiResp?.cacheHitRatio).toBe(0.8);

    const codexCached = extractTokenUsageFromRecord({
      usage: {
        input_tokens: 1000,
        output_tokens: 100,
        cached_input_tokens: 600,
      },
    });
    expect(codexCached?.cacheReadTokens).toBe(600);
    expect(codexCached?.cacheHitRatio).toBe(0.6);

    // Gemini usageMetadata (promptTokenCount, candidatesTokenCount, cachedContentTokenCount)
    const gemini = extractTokenUsageFromRecord({
      usageMetadata: {
        promptTokenCount: 4000,
        candidatesTokenCount: 512,
        cachedContentTokenCount: 3000,
      },
    });
    expect(gemini).toEqual({
      inputTokens: 4000,
      outputTokens: 512,
      cacheReadTokens: 3000,
      cacheCreationTokens: 0,
      cacheHitRatio: 0.75,
    });

    // Snake-case usage_metadata + camelCase cacheReadInputTokens
    const snakeGemini = extractTokenUsageFromRecord({
      result: {
        usage_metadata: {
          prompt_token_count: 2000,
          candidates_token_count: 100,
          cached_content_token_count: 1000,
        },
      },
    });
    expect(snakeGemini?.cacheReadTokens).toBe(1000);
    expect(snakeGemini?.cacheHitRatio).toBe(0.5);

    const camelCache = extractTokenUsageFromRecord({
      usage: {
        inputTokens: 500,
        outputTokens: 120,
        cacheReadInputTokens: 1500,
      },
    });
    expect(camelCache?.cacheReadTokens).toBe(1500);
    expect(camelCache?.cacheHitRatio).toBe(0.75);
  });

  it("3. mergeStreamTextChunk & dedupeRepeatedFinalText eliminate whitespace-variant double replies", () => {
    const streamed = "## 总结\n\n已完成服务端 Prompt 缓存优化与去重逻辑。\n\n- 修改了 runner.ts\n- 修改了 stream-exec.ts";
    const finalRespWithExtraBlankLine =
      "## 总结\n已完成服务端 Prompt 缓存优化与去重逻辑。\n- 修改了 runner.ts\n- 修改了 stream-exec.ts\n";

    // mergeStreamTextChunk should recognize whitespace-normalized duplicate and emit empty delta
    const merged = mergeStreamTextChunk(streamed, finalRespWithExtraBlankLine);
    expect(merged.delta).toBe("");
    expect(merged.next).toBe(streamed);

    // Superset final response with minor whitespace variance emits only the new tail
    const superset = `${finalRespWithExtraBlankLine}\n全部测试已通过。`;
    const mergedSuperset = mergeStreamTextChunk(streamed, superset);
    expect(mergedSuperset.next).toBe(superset);
    expect(mergedSuperset.delta.trim()).toBe("全部测试已通过。");

    // dedupeRepeatedFinalText collapses two near-identical halves differing by blank lines
    const doubled = `${streamed}\n\n\n${finalRespWithExtraBlankLine}`;
    const deduped = dedupeRepeatedFinalText(doubled);
    expect(deduped).toBe(streamed);
  });

  it("4. 8 curated default workflows & broadened shouldEnforceWorkflowEngine triggers", () => {
    const nets = listWorkflowNets(srv.store).filter((n) => n.builtIn);
    expect(nets.map((n) => n.name)).toEqual([
      "设计 + 直出",
      "设计 → 审批 → 并行 TDD → 验收",
      "盲选设计 → 直出",
      "设计 → 并行 TDD → 验收循环",
      "并行直出 → 跨模型终审",
      "排查诊断 → 定点修复 → 回归验收",
      "多端联调直出 → 双端实测验收",
      "零 Token 巡检 → 异常唤醒修复",
    ]);

    // Broadened triggers
    expect(shouldEnforceWorkflowEngine("让 Neon 写后端，Opus 写前端")).toBe(true);
    expect(shouldEnforceWorkflowEngine("一路高强度设计方案并落地实现")).toBe(true);
    expect(shouldEnforceWorkflowEngine("设计 + 直出完成缓存优化")).toBe(true);
    expect(shouldEnforceWorkflowEngine("两路盲选设计然后人工拍板")).toBe(true);
    expect(shouldEnforceWorkflowEngine("开启验收循环直到测试全绿")).toBe(true);
    expect(shouldEnforceWorkflowEngine("@Luna 按已确认方案开工执行")).toBe(true);

    // Still false for simple Q&A / tiny edits
    expect(shouldEnforceWorkflowEngine("把按钮颜色改成蓝色")).toBe(false);
    expect(shouldEnforceWorkflowEngine("帮我看看这个报错是什么原因")).toBe(false);
  });

  it("5. Silent Remote Wakeup (no spam user message) & Silent Greenlight endpoint", async () => {
    const snap0 = srv.store.getSnapshot();
    const group = snap0.groups[0]!;
    const localBot = snap0.bots[0]!;
    const peerNodeId = "iroh://peer-remote-wakeup-node";

    // Add an accepted friend + remote friend bot + an existing message
    let remoteBotId = "";
    let existingMsgId = "";
    srv.store.mutate("setup_remote_bot_for_wakeup", (snap) => {
      snap.friends.push({
        id: "friend_wakeup_1",
        name: "Jasper Peer",
        irohNodeId: peerNodeId,
        status: "accepted",
        dmThreadId: "thread_friend_wakeup_1",
        addedAt: Date.now(),
        updatedAt: Date.now(),
      } as unknown as (typeof snap.friends)[number]);
      remoteBotId = "remote:peer-remote-wakeup-node:bot_modric";
      snap.bots.push({
        ...structuredClone(localBot),
        id: remoteBotId,
        name: "莫德里奇",
        isRemoteFriendBot: true,
        ownerNodeId: peerNodeId,
        ownerId: "friend_wakeup_1",
        ownerName: "Jasper Peer",
        busy: false,
        turnPhase: "idle",
      });
      existingMsgId = "msg_existing_plan_1";
      (snap.messagesByThread[group.threadId] ??= []).push({
        id: existingMsgId,
        threadId: group.threadId,
        role: "bot",
        kind: "text",
        senderBotId: localBot.id,
        senderName: localBot.name,
        text: "方案已整理完毕，等待确认开工。",
        createdAt: Date.now(),
      });
    });

    const msgCountBefore = (srv.store.getSnapshot().messagesByThread[group.threadId] ?? []).length;
    const pushedWakeups: P2pRemoteWakeupPayload[] = [];
    registerP2pWakeupPusher(srv.store, async (payload) => {
      pushedWakeups.push(payload);
    });

    const pickRes = pickMessageForBot(srv.store, group.threadId, existingMsgId, remoteBotId);
    expect(pickRes.ok).toBe(true);
    expect((pickRes as { silentRemoteWakeup?: boolean }).silentRemoteWakeup).toBe(true);
    // MUST NOT insert any visible `@莫德里奇 请处理上面这条消息` user message!
    const msgsAfterPick = srv.store.getSnapshot().messagesByThread[group.threadId] ?? [];
    expect(msgsAfterPick.length).toBe(msgCountBefore);
    expect(msgsAfterPick.some((m) => m.text.includes("请处理上面这条消息"))).toBe(false);
    expect(pushedWakeups.length).toBe(1);
    expect(pushedWakeups[0]).toMatchObject({
      threadId: group.threadId,
      messageId: existingMsgId,
      botId: remoteBotId,
      botName: "莫德里奇",
    });

    // Receiving peer handles /api/p2p/sync/wakeup directly without creating spam user messages
    const sync = new P2pSyncCoordinator(srv.store);
    const wakeupRes = sync.handleIncomingWakeup(
      {
        fromNodeId: peerNodeId,
        threadId: group.threadId,
        groupId: group.id,
        messageId: existingMsgId,
        botId: `remote:me:${localBot.id}`,
        botName: localBot.name,
        requestedBy: "friend_wakeup_1",
        greenlight: true,
      },
      peerNodeId,
    );
    expect(wakeupRes.ok).toBe(true);
    expect(wakeupRes.botId).toBe(localBot.id);
    expect(wakeupRes.greenlight).toBe(true);
    const msgsAfterIncomingWakeup = srv.store.getSnapshot().messagesByThread[group.threadId] ?? [];
    // No spam user message created (only test-mode bot reply)
    expect(msgsAfterIncomingWakeup.some((m) => m.role === "user" && m.text.includes("请处理上面这条消息"))).toBe(false);

    // POST /api/threads/:threadId/greenlight unlocks oneShotWriteUnlocked and wakes target bot without spam user message
    const countBeforeGreenlight = (srv.store.getSnapshot().messagesByThread[group.threadId] ?? []).length;
    const glRes = await fetch(`${srv.baseUrl}/api/threads/${encodeURIComponent(group.threadId)}/greenlight`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ botId: localBot.id, messageId: existingMsgId }),
    });
    expect(glRes.status).toBe(200);
    const glBody = (await glRes.json()) as {
      ok: boolean;
      woken: boolean;
      discussionState?: { oneShotWriteUnlocked?: boolean };
    };
    expect(glBody.ok).toBe(true);
    expect(glBody.woken).toBe(true);
    expect(glBody.discussionState?.oneShotWriteUnlocked).toBe(true);
    const msgsAfterGreenlight = srv.store.getSnapshot().messagesByThread[group.threadId] ?? [];
    expect(msgsAfterGreenlight.length).toBeGreaterThanOrEqual(countBeforeGreenlight);
    expect(msgsAfterGreenlight.some((m) => m.role === "user" && m.text.includes("按已确认方案开工"))).toBe(false);
  });

  it("6. Remote Bot Busy TTL Watchdog resets stale remote bots (> 5 min) back to idle", () => {
    const peerNodeId = "iroh://peer-ttl-watchdog-node";
    const remoteBotId = "remote:peer-ttl-watchdog-node:bot_stale";
    const group = srv.store.getSnapshot().groups[0]!;

    srv.store.mutate("setup_remote_bot_ttl", (snap) => {
      snap.friends.push({
        id: "friend_ttl_1",
        name: "TTL Peer",
        irohNodeId: peerNodeId,
        status: "accepted",
        dmThreadId: "thread_friend_ttl_1",
        addedAt: Date.now(),
        updatedAt: Date.now(),
      } as unknown as (typeof snap.friends)[number]);
      snap.bots.push({
        ...structuredClone(snap.bots[0]!),
        id: remoteBotId,
        name: "StaleRemoteBot",
        engine: "codex",
        model: "gpt-5.3-codex",
        isRemoteFriendBot: true,
        ownerNodeId: peerNodeId,
        busy: false,
        turnPhase: "idle",
      });
    });

    const sync = new P2pSyncCoordinator(srv.store);
    const statusRes = sync.handleIncomingBotTurnStatus(
      {
        fromNodeId: peerNodeId,
        threadId: group.threadId,
        groupId: group.id,
        botId: remoteBotId,
        botName: "StaleRemoteBot",
        turnPhase: "thinking",
        currentActivity: "正在思考架构方案",
        busy: true,
        at: Date.now(),
      },
      peerNodeId,
    );
    expect(statusRes.ok).toBe(true);

    const busyBot = srv.store.getSnapshot().bots.find((b) => b.id === remoteBotId)!;
    expect(busyBot.busy).toBe(true);
    expect(busyBot.turnPhase).toBe("thinking");
    expect(busyBot.activeThreadId).toBe(group.threadId);

    // 2 minutes later: still fresh, must NOT be reset
    const sweptEarly = sync.sweepStaleRemoteBots(Date.now() + 2 * 60 * 1000);
    expect(sweptEarly).toEqual([]);
    expect(srv.store.getSnapshot().bots.find((b) => b.id === remoteBotId)?.busy).toBe(true);

    // 5 minutes + 5 seconds later: stale, must be reset to idle
    const sweptLate = sync.sweepStaleRemoteBots(Date.now() + 5 * 60 * 1000 + 5_000);
    expect(sweptLate).toEqual([remoteBotId]);

    const resetBot = srv.store.getSnapshot().bots.find((b) => b.id === remoteBotId)!;
    expect(resetBot.busy).toBe(false);
    expect(resetBot.turnPhase).toBe("idle");
    expect(resetBot.activeThreadId).toBeNull();
    expect(resetBot.currentActivity).toBeNull();
  });
});
