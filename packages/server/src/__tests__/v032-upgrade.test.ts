import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type {
  Bot,
  BotGuardrailRule,
  DocItem,
  EngineAccountStatus,
  MiniAppItem,
} from "@3pace/shared";
import { afterEach, describe, expect, it } from "vitest";
import {
  addEngineAccount,
  clearAllAccountRateLimits,
  clearLiveQuotaCache,
  evaluateAccountQuotaGuard,
  findNextAvailableSameEngineAccount,
  isAccountRateLimited,
  markAccountRateLimited,
  resolveBestAvailableAccountForModel,
  sanitizeAccountQuotaGuard,
  updateEngineAccount,
} from "../ai/engines.ts";
import { setCachedLiveQuota } from "../ai/quota-live.ts";
import {
  THREEPACE_PLATFORM_HANDBOOK,
  buildSplitPromptContext,
  clearCliSessionSlot,
  cliSessionKey,
  getCliSessionSlot,
  resolveTurnWorkflowSnapshot,
  setCliSessionSlot,
} from "../ai/runner.ts";
import { pruneOrphanGroupBotIds } from "../crud-handlers.ts";
import { type RunningThreePaceServer, startThreePaceServer } from "../index.ts";
import { canPeerWriteExistingDoc, canPeerWriteMiniApp, sanitizeMiniAppForP2p } from "../p2p/sync.ts";
import { checkFileAccess, evaluateBotCustomGuardrails } from "../permissions.ts";
import { MAX_SOFT_GUARDRAIL_RULES } from "../runtime/guardrails.ts";
import { TOOL_DESCRIPTORS, invokeRegisteredTool } from "../tool-registry.ts";

const tempDirs: string[] = [];
const runningServers: RunningThreePaceServer[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

async function api<T = Record<string, unknown>>(
  baseUrl: string,
  pathname: string,
  init?: RequestInit,
): Promise<{ status: number; body: T }> {
  const res = await fetch(`${baseUrl}${pathname}`, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      ...(init?.headers ?? {}),
    },
  });
  const body = (await res.json()) as T;
  return { status: res.status, body };
}

afterEach(async () => {
  clearAllAccountRateLimits();
  clearLiveQuotaCache();
  while (runningServers.length > 0) {
    const srv = runningServers.pop()!;
    await srv.close();
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("3pace v0.3.2 Server Architecture & Root-Cause Fixes", () => {
  it("1. Quota Guard Bug 1: maxDailyPct NEVER false-blocks on 7d cumulative when fiveHourAvailable=false; maxWeeklyPct DOES trigger fallback", () => {
    const dataDir = makeTempDir("3pace-v032-qguard-");
    const acc = addEngineAccount(dataDir, {
      engine: "claude",
      label: "Claude Primary",
      apiKey: "sk-ant-test-111",
      quotaGuard: {
        maxDailyPct: 20,
        onLimitAction: "fallback",
      },
    }).account;

    // Seed live quota cache: 5h window unavailable, 7d weekly used = 42%
    setCachedLiveQuota("claude", acc.profileDir, {
      fiveHourAvailable: false,
      fiveHourUsedPct: 0,
      fiveHourLeftPct: null,
      fiveHourResetsAt: null,
      sevenDayAvailable: true,
      weeklyUsedPct: 42,
      sevenDayLeftPct: 58,
      sevenDayResetsAt: "2026-12-12T00:00:00.000Z",
      planLabel: "Max",
      liveCheckedAt: new Date().toISOString(),
    });

    // Bug 1 Fix: maxDailyPct=20 MUST NOT compare against weeklyUsedPct=42!
    const evalWithoutWeekly = evaluateAccountQuotaGuard(dataDir, "claude", acc.id);
    expect(evalWithoutWeekly.allowed).toBe(true);
    expect(evalWithoutWeekly.action).toBe("allow");

    // sanitizeAccountQuotaGuard must preserve maxWeeklyPct
    const sanitized = sanitizeAccountQuotaGuard({
      maxDailyPct: 20,
      maxWeeklyPct: 40,
      onLimitAction: "fallback",
    });
    expect(sanitized?.maxDailyPct).toBe(20);
    expect(sanitized?.maxWeeklyPct).toBe(40);

    // Setting maxWeeklyPct=40 with weeklyUsedPct=42 MUST trigger fallback!
    updateEngineAccount(dataDir, acc.id, {
      quotaGuard: {
        maxDailyPct: 20,
        maxWeeklyPct: 40,
        onLimitAction: "fallback",
      },
    });
    // updateEngineAccount clears in-memory live quota cache; re-hydrate live snapshot
    setCachedLiveQuota("claude", acc.profileDir, {
      fiveHourAvailable: false,
      fiveHourUsedPct: 0,
      fiveHourLeftPct: null,
      fiveHourResetsAt: null,
      sevenDayAvailable: true,
      weeklyUsedPct: 42,
      sevenDayLeftPct: 58,
      sevenDayResetsAt: "2026-12-12T00:00:00.000Z",
      planLabel: "Max",
      liveCheckedAt: new Date().toISOString(),
    });
    const evalWithWeekly = evaluateAccountQuotaGuard(dataDir, "claude", acc.id);
    expect(evalWithWeekly.allowed).toBe(false);
    expect(evalWithWeekly.action).toBe("fallback");
    expect(evalWithWeekly.reason).toContain("42%");
    expect(evalWithWeekly.reason).toContain("40%");
  });

  it("2. Quota Guard Bug 2: rate-limit cooldown skips uncached backup & rolls back to healthy primary; cli-sessions.json isolates sessionId per accountProfileId", () => {
    const dataDir = makeTempDir("3pace-v032-cooldown-");
    const accPrimary = addEngineAccount(dataDir, {
      engine: "claude",
      label: "Claude Primary",
      apiKey: "sk-ant-primary",
    }).account;
    const accBackup = addEngineAccount(dataDir, {
      engine: "claude",
      label: "Claude Backup (Uncached)",
      apiKey: "sk-ant-backup",
    }).account;

    // Primary has known healthy quota; Backup has NO live quota cache
    setCachedLiveQuota("claude", accPrimary.profileDir, {
      fiveHourAvailable: true,
      fiveHourUsedPct: 15,
      fiveHourLeftPct: 85,
      fiveHourResetsAt: null,
      sevenDayAvailable: true,
      weeklyUsedPct: 30,
      sevenDayLeftPct: 70,
      sevenDayResetsAt: null,
      planLabel: "Max",
      liveCheckedAt: new Date().toISOString(),
    });

    // Mark uncached backup as rate-limited (e.g. hit 429)
    markAccountRateLimited("claude", accBackup.id, {
      cooldownMs: 30 * 60_000,
      reason: "HTTP 429 rate limit exceeded",
    });
    const rlState = isAccountRateLimited("claude", accBackup.id);
    expect(rlState.limited).toBe(true);
    expect(rlState.reason).toContain("429");
    expect(typeof rlState.until).toBe("number");

    // resolveBestAvailableAccountForModel starting from rate-limited backup MUST rollback to healthy primary!
    const mockStatuses: EngineAccountStatus[] = [
      {
        engine: "claude",
        label: "Claude",
        available: true,
        cliInstalled: true,
        apiKeyConfigured: true,
        activeAccountId: accBackup.id,
        defaultModel: "claude-opus-4-6",
        models: [{ id: "claude-opus-4-6", label: "Claude Opus 4.6" }],
        accounts: [
          {
            ...accPrimary,
            authenticated: true,
            active: false,
            quota: {
              fiveHourAvailable: true,
              fiveHourUsedPct: 15,
              fiveHourLeftPct: 85,
              sevenDayAvailable: true,
              weeklyUsedPct: 30,
              sevenDayLeftPct: 70,
              tokensToday: 0,
              turnsToday: 0,
              estimatedCostUsd: 0,
              status: "healthy",
              resetLabel: "5h剩余 85%",
            },
          },
          {
            ...accBackup,
            authenticated: true,
            active: true,
          },
        ],
      },
    ];

    const resolved = resolveBestAvailableAccountForModel(
      dataDir,
      undefined,
      "claude",
      accBackup.id,
      "claude-opus-4-6",
      { engineStatuses: mockStatuses },
    );
    expect(resolved.accountId).toBe(accPrimary.id);
    expect(resolved.switchedFrom).toBe(accBackup.id);

    // findNextAvailableSameEngineAccount excluding nothing except default_claude picks known-healthy primary over rate-limited backup
    const nextAcc = findNextAvailableSameEngineAccount(dataDir, "claude", ["default_claude"]);
    expect(nextAcc?.id).toBe(accPrimary.id);

    // Account-scoped cli-sessions.json: switching accounts NEVER reuses old account's sessionId
    const keyA = cliSessionKey("thr_1", "bot_1", "claude", accPrimary.id);
    const keyB = cliSessionKey("thr_1", "bot_1", "claude", accBackup.id);
    expect(keyA).not.toBe(keyB);

    setCliSessionSlot(dataDir, "thr_1", "bot_1", "claude", "sess_primary_abc", "msg_1", accPrimary.id);
    expect(getCliSessionSlot(dataDir, "thr_1", "bot_1", "claude", accPrimary.id)?.sessionId).toBe("sess_primary_abc");
    // Switching to backup account MUST return undefined (NEVER sess_primary_abc!)
    expect(getCliSessionSlot(dataDir, "thr_1", "bot_1", "claude", accBackup.id)).toBeUndefined();

    setCliSessionSlot(dataDir, "thr_1", "bot_1", "claude", "sess_backup_xyz", "msg_2", accBackup.id);
    expect(getCliSessionSlot(dataDir, "thr_1", "bot_1", "claude", accPrimary.id)?.sessionId).toBe("sess_primary_abc");
    expect(getCliSessionSlot(dataDir, "thr_1", "bot_1", "claude", accBackup.id)?.sessionId).toBe("sess_backup_xyz");

    clearCliSessionSlot(dataDir, "thr_1", "bot_1", "claude", accBackup.id);
    expect(getCliSessionSlot(dataDir, "thr_1", "bot_1", "claude", accBackup.id)).toBeUndefined();
    expect(getCliSessionSlot(dataDir, "thr_1", "bot_1", "claude", accPrimary.id)?.sessionId).toBe("sess_primary_abc");
  });

  it("3. pruneOrphanGroupBotIds scrubs ghost memberBotIds while preserving valid bots", async () => {
    const dataDir = makeTempDir("3pace-v032-ghost-");
    const srv = await startThreePaceServer({ port: 0, dataDir });
    runningServers.push(srv);

    const createdBot = await api<{ ok: boolean; bot: Bot }>(srv.baseUrl, "/api/bots", {
      method: "POST",
      body: JSON.stringify({ name: "ValidBot", title: "Engineer", engine: "claude", model: "claude-opus-4-6" }),
    });
    expect(createdBot.status).toBe(200);
    const validBotId = createdBot.body.bot.id;

    const createdGrp = await api<{ ok: boolean; group: { id: string } }>(srv.baseUrl, "/api/groups", {
      method: "POST",
      body: JSON.stringify({ name: "Test Room", memberBotIds: [validBotId] }),
    });
    expect(createdGrp.status).toBe(200);
    const targetGroupId = createdGrp.body.group.id;

    srv.store.mutate("seed_ghost_bot", (snap) => {
      const grp = snap.groups.find((g) => g.id === targetGroupId)!;
      grp.memberBotIds = [validBotId, "bot_ghost_deleted_1", "bot_ghost_deleted_2", validBotId];
      grp.defaultResponder = { kind: "bot", botId: "bot_ghost_deleted_1" };
    });

    const res = pruneOrphanGroupBotIds(srv.store);
    expect(res.prunedCount).toBe(3); // 2 ghosts + 1 duplicate
    expect(res.affectedGroupIds).toContain(targetGroupId);

    const cleanedGrp = srv.store.getSnapshot().groups.find((g) => g.id === targetGroupId)!;
    expect(cleanedGrp.memberBotIds).toEqual([validBotId]);
    expect(cleanedGrp.defaultResponder?.kind).not.toBe("bot");

    // Second call is a clean no-op
    const res2 = pruneOrphanGroupBotIds(srv.store);
    expect(res2.prunedCount).toBe(0);
  });

  it("4. Design First: POST /api/design-spec/commit persists Spec doc & thread card, tools registered in tool-registry & handbook", async () => {
    const dataDir = makeTempDir("3pace-v032-design-");
    const srv = await startThreePaceServer({ port: 0, dataDir });
    runningServers.push(srv);

    // 1) Both Bot self-invocation tools registered in TOOL_DESCRIPTORS and documented in THREEPACE_PLATFORM_HANDBOOK
    expect(TOOL_DESCRIPTORS.some((t) => t.name === "start_interview_card")).toBe(true);
    expect(TOOL_DESCRIPTORS.some((t) => t.name === "commit_design_spec")).toBe(true);
    expect(THREEPACE_PLATFORM_HANDBOOK).toContain("start_interview_card");
    expect(THREEPACE_PLATFORM_HANDBOOK).toContain("commit_design_spec");

    const botRes = await api<{ ok: boolean; bot: Bot }>(srv.baseUrl, "/api/bots", {
      method: "POST",
      body: JSON.stringify({ name: "ArchitectBot", title: "Architect", engine: "claude", model: "claude-opus-4-6" }),
    });
    const bot = botRes.body.bot;
    const threadId = bot.dmThreadId;

    // 2) POST /api/design-spec/commit persists DocItem & posts thread message
    const commitRes = await api<{ ok: boolean; doc: DocItem; message: { id: string; text: string } }>(
      srv.baseUrl,
      "/api/design-spec/commit",
      {
        method: "POST",
        body: JSON.stringify({
          threadId,
          botId: bot.id,
          title: "v0.3.2 权限架构设计规格书",
          specMarkdown: "## 数据结构\n- 4级权限\n## 验证计划\n- 全量测试通过",
          autoWakeExecution: true,
          skipAutoWake: true,
        }),
      },
    );
    expect(commitRes.status).toBe(200);
    expect(commitRes.body.ok).toBe(true);
    expect(commitRes.body.doc.kind).toBe("doc");
    expect(commitRes.body.doc.title).toBe("v0.3.2 权限架构设计规格书");
    expect(commitRes.body.doc.content).toContain("4级权限");
    expect(commitRes.body.message.text).toContain("v0.3.2 权限架构设计规格书");

    // 3) Verify start_interview_card works via invokeRegisteredTool
    const intvToolRes = invokeRegisteredTool(srv.store, {
      tool: "start_interview_card",
      botId: bot.id,
      threadId,
      args: {
        topic: "API 接口风格对齐",
        questions: [
          {
            id: "q1",
            prompt: "分页格式偏好？",
            options: ["Cursor 分页", "Offset 分页"],
            recommended: "Cursor 分页",
          },
        ],
      },
    });
    expect(intvToolRes.ok).toBe(true);
    expect(intvToolRes.status).toBe("executed");

    // 4) Verify designFirst directive injected in buildSplitPromptContext
    const promptCtx = buildSplitPromptContext(
      srv.store.getSnapshot(),
      threadId,
      bot,
      false,
      null,
      srv.store,
      { workflowTopMode: "execute", designFirst: "self_design" },
    );
    expect(promptCtx.systemPrompt).toContain("STRICTLY READ-ONLY Design Turn");
    expect(promptCtx.systemPrompt).toContain("commit_design_spec");

    // 5) Verify resolveTurnWorkflowSnapshot honors explicit designFirst override in Execute mode even with workflowMode="chat"
    const wfSnap = resolveTurnWorkflowSnapshot(srv.store.getSnapshot(), threadId, {
      workflowTopMode: "execute",
      workflowMode: "chat",
      designFirst: "align_first",
    });
    expect(wfSnap.workflowTopMode).toBe("execute");
    expect(wfSnap.designFirst).toBe("align_first");
  });

  it("5. Poteto Mistake-to-Guardrail Engine: hard_block denies tool & bumps hitCount, soft_rule dedupes & caps at 15", async () => {
    const dataDir = makeTempDir("3pace-v032-guardrails-");
    const srv = await startThreePaceServer({ port: 0, dataDir });
    runningServers.push(srv);

    const botRes = await api<{ ok: boolean; bot: Bot }>(srv.baseUrl, "/api/bots", {
      method: "POST",
      body: JSON.stringify({ name: "GuardBot", title: "Coder", engine: "claude", model: "claude-opus-4-6" }),
    });
    const projRes = await api<{ ok: boolean; project: { id: string } }>(srv.baseUrl, "/api/projects", {
      method: "POST",
      body: JSON.stringify({ name: "GuardProject" }),
    });
    const bot = botRes.body.bot;
    const project = projRes.body.project;

    // 1) File-path ban classified as hard_block + deny; supports both note/mistakeText & messageId/sourceMessageId and returns top-level kind/activeSoftCount/maxSoftCount
    const hardRes = await api<{
      ok: boolean;
      rule: BotGuardrailRule;
      kind: string;
      activeSoftCount: number;
      maxSoftCount: number;
    }>(
      srv.baseUrl,
      "/api/guardrails/from-mistake",
      {
        method: "POST",
        body: JSON.stringify({
          botId: bot.id,
          mistakeText: "Do not edit packages/server/src/seed-studio.ts",
          sourceMessageId: "msg_mistake_123",
          scope: "bot",
        }),
      },
    );
    expect(hardRes.status).toBe(200);
    expect(hardRes.body.ok).toBe(true);
    expect(hardRes.body.kind).toBe("hard_block");
    expect(hardRes.body.activeSoftCount).toBe(0);
    expect(hardRes.body.maxSoftCount).toBe(MAX_SOFT_GUARDRAIL_RULES);
    expect(hardRes.body.rule.kind).toBe("hard_block");
    expect(hardRes.body.rule.policy).toBe("deny");
    expect(hardRes.body.rule.pattern).toContain("seed-studio.ts");
    expect(hardRes.body.rule.sourceMessageId).toBe("msg_mistake_123");
    expect(hardRes.body.rule.enabled).toBe(true);
    expect(hardRes.body.rule.hitCount).toBe(0);

    // Hard guardrail with pattern "seed-studio.ts" MUST NOT falsely block unrelated safe tool calls like "doc_edit"!
    const safeDocEditEval = evaluateBotCustomGuardrails(
      srv.store.getSnapshot().bots.find((b) => b.id === bot.id)!,
      "doc_edit",
      "edit quarterly notes",
    );
    expect(safeDocEditEval.policy).toBe("allow");

    // 2) Enforced deterministically by invokeRegisteredTool -> blocks & increments hitCount with zero user popup
    const blockedTool = invokeRegisteredTool(srv.store, {
      tool: "local_repo_diff",
      botId: bot.id,
      threadId: bot.dmThreadId,
      args: {
        filePath: "packages/server/src/seed-studio.ts",
        summary: "edit seed-studio.ts",
      },
    });
    expect(blockedTool.ok).toBe(false);
    expect(blockedTool.code).toBe("BOT_CUSTOM_GUARDRAIL_DENIED");
    expect(blockedTool.actionCard).toBeUndefined();

    const botAfterHit = srv.store.getSnapshot().bots.find((b) => b.id === bot.id)!;
    const matchedHardRule = botAfterHit.callPolicy.customGuardrails?.find((r) => r.id === hardRes.body.rule.id);
    expect(matchedHardRule?.hitCount).toBe(1);

    // Disabling the rule via PATCH /api/bots/:botId/guardrails/:ruleId turns off enforcement
    const disabledRes = await api<{ ok: boolean; rule: BotGuardrailRule }>(
      srv.baseUrl,
      `/api/bots/${bot.id}/guardrails/${hardRes.body.rule.id}`,
      { method: "PATCH", body: JSON.stringify({ enabled: false }) },
    );
    expect(disabledRes.status).toBe(200);
    expect(disabledRes.body.rule.enabled).toBe(false);
    const evalDisabled = evaluateBotCustomGuardrails(
      srv.store.getSnapshot().bots.find((b) => b.id === bot.id)!,
      "local_repo_diff",
      "edit seed-studio.ts",
      { filePath: "packages/server/src/seed-studio.ts" },
    );
    expect(evalDisabled.policy).toBe("allow");

    // 3) Engineering principles classified as soft_rule, deduplicated & capped at MAX_SOFT_GUARDRAIL_RULES (15)
    const soft1 = await api<{
      ok: boolean;
      rule: BotGuardrailRule;
      kind: string;
      activeSoftCount: number;
      maxSoftCount: number;
      deduplicated: boolean;
    }>(
      srv.baseUrl,
      "/api/guardrails/from-mistake",
      {
        method: "POST",
        body: JSON.stringify({
          projectId: project.id,
          scope: "project",
          mistakeText: "记住：先查清根因再动手改代码",
          sourceMessageId: "msg_soft_1",
        }),
      },
    );
    expect(soft1.status).toBe(200);
    expect(soft1.body.kind).toBe("soft_rule");
    expect(soft1.body.activeSoftCount).toBe(1);
    expect(soft1.body.maxSoftCount).toBe(MAX_SOFT_GUARDRAIL_RULES);
    expect(soft1.body.rule.kind).toBe("soft_rule");
    expect(soft1.body.rule.policy).toBe("allow");
    expect(soft1.body.rule.sourceMessageId).toBe("msg_soft_1");
    expect(soft1.body.deduplicated).toBe(false);

    // Duplicate note deduplicates instead of creating a second copy
    const softDup = await api<{ ok: boolean; rule: BotGuardrailRule; deduplicated: boolean }>(
      srv.baseUrl,
      "/api/guardrails/from-mistake",
      {
        method: "POST",
        body: JSON.stringify({
          projectId: project.id,
          scope: "project",
          note: "先查清根因再动手改代码",
        }),
      },
    );
    expect(softDup.body.deduplicated).toBe(true);
    expect(softDup.body.rule.id).toBe(soft1.body.rule.id);

    // Add 17 distinct soft rules to project -> active soft_rule count MUST stay capped at 15!
    for (let i = 1; i <= 17; i++) {
      await api(srv.baseUrl, "/api/guardrails/from-mistake", {
        method: "POST",
        body: JSON.stringify({
          projectId: project.id,
          scope: "project",
          note: `工程原则编号${i}：保持模块边界清晰简洁`,
        }),
      });
    }
    const projAfter = srv.store.getSnapshot().projects.find((p) => p.id === project.id)!;
    const activeSoftCount = (projAfter.guardrailRules ?? []).filter(
      (r) => r.kind === "soft_rule" && r.enabled !== false,
    ).length;
    expect(activeSoftCount).toBe(MAX_SOFT_GUARDRAIL_RULES);

    // Delete a project guardrail rule cleanly
    const delRuleId = projAfter.guardrailRules![0]!.id;
    const delRes = await api<{ ok: boolean; deletedId: string }>(
      srv.baseUrl,
      `/api/projects/${project.id}/guardrails/${delRuleId}`,
      { method: "DELETE" },
    );
    expect(delRes.status).toBe(200);
    expect(delRes.body.deletedId).toBe(delRuleId);
  });

  it("6. Google Sheet 4-tier access (viewer/maintainer/admin/owner), ownership transfer for Docs & MiniApps, and MiniApp URL<->HTML mode switch", async () => {
    const dataDir = makeTempDir("3pace-v032-access-");
    const srv = await startThreePaceServer({ port: 0, dataDir });
    runningServers.push(srv);

    // Seed two friends: Bob (viewer/maintainer/new owner) & Carol (admin)
    srv.store.mutate("seed_v032_friends", (snap) => {
      snap.friends.push(
        {
          id: "fr_bob",
          name: "Bob",
          irohNodeId: "iroh://bob-node-1111",
          status: "online",
          dmThreadId: "thr_fr_bob",
          addedAt: Date.now(),
        },
        {
          id: "fr_carol",
          name: "Carol",
          irohNodeId: "iroh://carol-node-2222",
          status: "online",
          dmThreadId: "thr_fr_carol",
          addedAt: Date.now(),
        },
      );
    });

    // 1) Create private doc & grant 4-tier access (Bob=viewer, Carol=admin)
    const docCreate = await api<{ ok: boolean; doc: DocItem }>(srv.baseUrl, "/api/docs", {
      method: "POST",
      body: JSON.stringify({ title: "Q4 预算表", kind: "sheet" }),
    });
    expect(docCreate.status).toBe(200);
    const docId = docCreate.body.doc.id;
    expect(docCreate.body.doc.ownerName).toBe(srv.store.getSnapshot().me.name);

    const shareRes = await api<{ ok: boolean; doc: DocItem }>(srv.baseUrl, `/api/docs/${docId}/share`, {
      method: "POST",
      body: JSON.stringify({
        accessGrants: [
          { targetKind: "friend", targetId: "fr_bob", targetName: "Bob", access: "viewer" },
          { targetKind: "friend", targetId: "fr_carol", targetName: "Carol", access: "admin" },
        ],
      }),
    });
    expect(shareRes.status).toBe(200);
    expect(shareRes.body.doc.grants.find((g) => g.targetId === "fr_bob")?.access).toBe("viewer");
    expect(shareRes.body.doc.grants.find((g) => g.targetId === "fr_carol")?.access).toBe("admin");
    // Owner's own local doc MUST keep sharedByName unset when sharing to others
    expect(shareRes.body.doc.sharedByName ?? null).toBeNull();

    const snap1 = srv.store.getSnapshot();
    const doc1 = snap1.docs.find((d) => d.id === docId)!;
    const bob = snap1.friends.find((f) => f.id === "fr_bob")!;
    const carol = snap1.friends.find((f) => f.id === "fr_carol")!;

    // Bob (viewer) can read, CANNOT write, CANNOT manage
    expect(checkFileAccess({ doc: doc1, userId: "fr_bob", userProjectIds: [], requiredAccess: "read" }).allowed).toBe(true);
    expect(checkFileAccess({ doc: doc1, userId: "fr_bob", userProjectIds: [], requiredAccess: "write" }).allowed).toBe(false);
    expect(checkFileAccess({ doc: doc1, userId: "fr_bob", userProjectIds: [], requiredAccess: "admin" }).allowed).toBe(false);
    expect(canPeerWriteExistingDoc(snap1, doc1, bob, "bob-node-1111")).toBe(false);

    // Carol (admin) CAN read, CAN write, AND CAN manage
    expect(checkFileAccess({ doc: doc1, userId: "fr_carol", userProjectIds: [], requiredAccess: "write" }).allowed).toBe(true);
    expect(checkFileAccess({ doc: doc1, userId: "fr_carol", userProjectIds: [], requiredAccess: "admin" }).allowed).toBe(true);
    expect(canPeerWriteExistingDoc(snap1, doc1, carol, "carol-node-2222")).toBe(true);

    // Upgrade Bob to maintainer -> CAN write, CANNOT manage
    await api(srv.baseUrl, `/api/docs/${docId}/share`, {
      method: "POST",
      body: JSON.stringify({
        accessGrants: [
          { targetKind: "friend", targetId: "fr_bob", targetName: "Bob", access: "maintainer" },
          { targetKind: "friend", targetId: "fr_carol", targetName: "Carol", access: "admin" },
        ],
      }),
    });
    const snap2 = srv.store.getSnapshot();
    const doc2 = snap2.docs.find((d) => d.id === docId)!;
    expect(checkFileAccess({ doc: doc2, userId: "fr_bob", userProjectIds: [], requiredAccess: "write" }).allowed).toBe(true);
    expect(checkFileAccess({ doc: doc2, userId: "fr_bob", userProjectIds: [], requiredAccess: "admin" }).allowed).toBe(false);
    expect(canPeerWriteExistingDoc(snap2, doc2, bob, "bob-node-1111")).toBe(true);

    // 2) Transfer Doc ownership to Bob -> Bob becomes owner, old grant removed, previous owner kept as maintainer!
    const transferDocRes = await api<{ ok: boolean; doc: DocItem }>(
      srv.baseUrl,
      `/api/docs/${docId}/transfer-owner`,
      { method: "POST", body: JSON.stringify({ newOwnerFriendId: "fr_bob" }) },
    );
    expect(transferDocRes.status).toBe(200);
    expect(transferDocRes.body.doc.ownerId).toBe("fr_bob");
    expect(transferDocRes.body.doc.ownerName).toBe("Bob");
    expect(transferDocRes.body.doc.ownerNodeId).toBe("iroh://bob-node-1111");
    expect(transferDocRes.body.doc.sharedByName).toBe("Bob");
    expect(transferDocRes.body.doc.sharedByFriendId).toBe("fr_bob");
    expect(transferDocRes.body.doc.grants.some((g) => g.targetId === "fr_bob")).toBe(false);
    expect(
      transferDocRes.body.doc.grants.some(
        (g) => g.targetId === srv.store.getSnapshot().me.id && g.access === "maintainer",
      ),
    ).toBe(true);

    // 3) MiniApp: URL <-> HTML mode switch preserves stateData & re-infers appKind + 4-tier share + transfer-owner
    const createAppRes = await api<{ ok: boolean; miniApp: MiniAppItem }>(srv.baseUrl, "/api/mini-apps", {
      method: "POST",
      body: JSON.stringify({
        name: "团队看板",
        kind: "url",
        url: "https://kanban.example.com",
      }),
    });
    expect(createAppRes.status).toBe(200);
    const appId = createAppRes.body.miniApp.id;
    expect(createAppRes.body.miniApp.appKind).toBe("web");
    expect(createAppRes.body.miniApp.ownerName).toBe(srv.store.getSnapshot().me.name);

    // Save some stateData before switching modes
    await api(srv.baseUrl, `/api/mini-apps/${appId}/state`, {
      method: "PATCH",
      body: JSON.stringify({ patch: { sprint: "v0.3.2", items: 7 } }),
    });

    // Switch URL -> HTML using `html` alias without losing stateData
    const toHtml = await api<{ ok: boolean; miniApp: MiniAppItem }>(srv.baseUrl, `/api/mini-apps/${appId}`, {
      method: "PATCH",
      body: JSON.stringify({
        kind: "html",
        html: "<!doctype html><h1>Kanban</h1>",
      }),
    });
    expect(toHtml.status).toBe(200);
    expect(toHtml.body.miniApp.kind).toBe("html");
    expect(toHtml.body.miniApp.appKind).toBe("ide");
    expect(toHtml.body.miniApp.htmlContent).toBe("<!doctype html><h1>Kanban</h1>");
    expect(toHtml.body.miniApp.stateData).toMatchObject({ sprint: "v0.3.2", items: 7 });

    // Switch HTML -> URL back cleanly
    const toUrl = await api<{ ok: boolean; miniApp: MiniAppItem }>(srv.baseUrl, `/api/mini-apps/${appId}`, {
      method: "PATCH",
      body: JSON.stringify({
        kind: "url",
        url: "https://kanban-v2.example.com",
      }),
    });
    expect(toUrl.status).toBe(200);
    expect(toUrl.body.miniApp.kind).toBe("url");
    expect(toUrl.body.miniApp.appKind).toBe("web");
    expect(toUrl.body.miniApp.url).toBe("https://kanban-v2.example.com");
    expect(toUrl.body.miniApp.stateData).toMatchObject({ sprint: "v0.3.2", items: 7 });

    // Share MiniApp with viewer/maintainer grants & verify canPeerWriteMiniApp
    const shareAppRes = await api<{ ok: boolean; miniApp: MiniAppItem }>(
      srv.baseUrl,
      `/api/mini-apps/${appId}/share`,
      {
        method: "POST",
        body: JSON.stringify({
          accessGrants: [
            { targetKind: "friend", targetId: "fr_bob", targetName: "Bob", access: "viewer" },
            { targetKind: "friend", targetId: "fr_carol", targetName: "Carol", access: "maintainer" },
          ],
        }),
      },
    );
    expect(shareAppRes.status).toBe(200);
    // Owner's own local MiniApp MUST keep sharedByName unset when sharing to others
    expect(shareAppRes.body.miniApp.sharedByName ?? null).toBeNull();
    const snapApp = srv.store.getSnapshot();
    const sharedApp = snapApp.miniApps.find((a) => a.id === appId)!;
    expect(canPeerWriteMiniApp(snapApp, sharedApp, bob, "bob-node-1111")).toBe(false);
    expect(canPeerWriteMiniApp(snapApp, sharedApp, carol, "carol-node-2222")).toBe(true);

    // Verify sanitizeMiniAppForP2p canonicalizes & includes scoped accessGrants for recipient peer
    const sanitizedForCarol = sanitizeMiniAppForP2p(sharedApp, snapApp, carol);
    expect(sanitizedForCarol.accessGrants).toHaveLength(1);
    expect(sanitizedForCarol.accessGrants?.[0]?.targetId).toBe("iroh://carol-node-2222");
    expect(sanitizedForCarol.accessGrants?.[0]?.access).toBe("maintainer");

    // Maintainer (Carol) P2P sync MUST NOT hijack ownerNodeId / ownerName / accessGrants!
    const hijackRes = await api<{ ok: boolean; miniAppId?: string }>(
      srv.baseUrl,
      "/api/p2p/sync/miniapp",
      {
        method: "POST",
        body: JSON.stringify({
          fromNodeId: "iroh://carol-node-2222",
          fromName: "Carol",
          miniApp: {
            id: appId,
            name: "团队看板 (Carol Edit)",
            kind: "url",
            url: "https://kanban-v2.example.com",
            ownerId: "iroh://carol-node-2222",
            ownerNodeId: "iroh://carol-node-2222",
            ownerName: "Carol",
            visibility: "private",
            accessGrants: [],
            updatedAt: Date.now() + 5_000,
          },
        }),
      },
    );
    expect(hijackRes.status).toBe(200);
    expect(hijackRes.body.ok).toBe(true);
    const appAfterCarolSync = srv.store.getSnapshot().miniApps.find((a) => a.id === appId) as
      | (MiniAppItem & { ownerId?: string | null; ownerFriendId?: string | null; ownerNodeId?: string | null })
      | undefined;
    expect(appAfterCarolSync?.name).toBe("团队看板 (Carol Edit)");
    // Ownership and grants remain intact (NOT hijacked by maintainer Carol!)
    expect(appAfterCarolSync?.ownerName).toBe(srv.store.getSnapshot().me.name);
    expect(appAfterCarolSync?.ownerNodeId).not.toBe("iroh://carol-node-2222");
    expect(appAfterCarolSync?.ownerFriendId ?? null).toBeNull();
    expect(appAfterCarolSync?.accessGrants?.some((g) => g.targetId === "fr_carol")).toBe(true);

    // Transfer MiniApp ownership to Bob
    const transferAppRes = await api<{
      ok: boolean;
      miniApp: MiniAppItem & { ownerId?: string; ownerFriendId?: string; ownerNodeId?: string };
    }>(srv.baseUrl, `/api/mini-apps/${appId}/transfer-owner`, {
      method: "POST",
      body: JSON.stringify({ newOwnerFriendId: "fr_bob" }),
    });
    expect(transferAppRes.status).toBe(200);
    expect(transferAppRes.body.miniApp.ownerName).toBe("Bob");
    expect(transferAppRes.body.miniApp.ownerFriendId).toBe("fr_bob");
    expect(transferAppRes.body.miniApp.sharedByName).toBe("Bob");
    expect(transferAppRes.body.miniApp.sharedByFriendId).toBe("fr_bob");
    expect(transferAppRes.body.miniApp.accessGrants?.some((g) => g.targetId === "fr_bob")).toBe(false);
    expect(
      transferAppRes.body.miniApp.accessGrants?.some(
        (g) => g.targetId === srv.store.getSnapshot().me.id && g.access === "maintainer",
      ),
    ).toBe(true);

    // When Bob (the verified owner) transfers ownership BACK to me via P2P sync, local record flips cleanly to me
    const myNodeId = srv.store.getSnapshot().me.irohNodeId || "iroh://local-me-node-9999";
    if (!srv.store.getSnapshot().me.irohNodeId) {
      srv.store.mutate("set_my_node_id_for_test", (snap) => {
        snap.me.irohNodeId = myNodeId;
      });
    }
    const transferBackRes = await api<{ ok: boolean }>(
      srv.baseUrl,
      "/api/p2p/sync/miniapp",
      {
        method: "POST",
        body: JSON.stringify({
          fromNodeId: "iroh://bob-node-1111",
          fromName: "Bob",
          miniApp: {
            id: appId,
            name: "团队看板",
            kind: "url",
            url: "https://kanban-v2.example.com",
            ownerNodeId: myNodeId,
            ownerName: srv.store.getSnapshot().me.name,
            updatedAt: Date.now() + 10_000,
          },
        }),
      },
    );
    expect(transferBackRes.status).toBe(200);
    expect(transferBackRes.body.ok).toBe(true);
    const appBackToMe = srv.store.getSnapshot().miniApps.find((a) => a.id === appId) as
      | (MiniAppItem & { ownerId?: string | null; ownerFriendId?: string | null; ownerNodeId?: string | null })
      | undefined;
    expect(appBackToMe?.ownerId).toBe(srv.store.getSnapshot().me.id);
    expect(appBackToMe?.ownerFriendId).toBeNull();
    expect(appBackToMe?.ownerName).toBe(srv.store.getSnapshot().me.name);
    // Since the "P2P owner echo" fix (ce8c6cf), sharedBy* fields are removed outright (not
    // nulled) once the item is owned locally, so no "shared by Bob" badge can linger.
    expect(appBackToMe).toBeDefined();
    expect(Object.prototype.hasOwnProperty.call(appBackToMe, "sharedByName")).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(appBackToMe, "sharedByFriendId")).toBe(false);
  });
});
