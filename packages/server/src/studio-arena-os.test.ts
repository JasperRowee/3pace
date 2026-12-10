import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import type {
  ActionCardPayload,
  AppBootstrapSnapshot,
  Bot,
  CoreWorkflowRhythm,
  EngineAccountProfile,
  EngineAccountStatus,
  Group,
  Message,
  Project,
  SkillItem,
  TaskLineItem,
  ThinkingModulePreset,
  WorkflowDefinition,
} from "@3pace/shared";
import { compileSkillForModel } from "@3pace/shared";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { resolveAccountExecutionContext } from "./ai/engines.ts";
import { buildSystemContext } from "./ai/runner.ts";
import { redactSecrets } from "./crud-studio.ts";
import { redactSecretsInText } from "./fs-ops.ts";
import { type RunningThreePaceServer, startThreePaceServer } from "./index.ts";
import { loadUserSettings, saveUserSettings } from "./runtime/settings-store.ts";
import { MCP_SESSION_HEADER, issueMcpSessionToken } from "./runtime/mcp-session.ts";
import { installCliProbeFixture } from "./test-support/cliProbeFixture.ts";

// default Claude / Codex accounts are asserted below: detectable CLIs in any environment (empty HOME, minimal PATH)
const cliProbe = installCliProbeFixture(["claude", "codex"]);
afterAll(() => cliProbe.dispose());

describe("Studio Skills, Thinking Modules, Workflows, Multi-Account CLI, OS Control & Model Lab Arena", () => {
  let tmpDir: string;
  let srv: RunningThreePaceServer;
  let prevDemo: string | undefined;
  let prevTest: string | undefined;

  beforeEach(async () => {
    prevDemo = process.env.THREE_PACE_DEMO_SEED;
    prevTest = process.env.THREE_PACE_TEST_MODE;
    process.env.THREE_PACE_TEST_MODE = "1";
    process.env.THREE_PACE_DEMO_SEED = "1";
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "3pace-upgrade-test-"));
    srv = await startThreePaceServer({ port: 0, host: "127.0.0.1", dataDir: tmpDir });
  });

  afterEach(async () => {
    await srv.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
    if (prevDemo === undefined) delete process.env.THREE_PACE_DEMO_SEED;
    else process.env.THREE_PACE_DEMO_SEED = prevDemo;
    if (prevTest === undefined) delete process.env.THREE_PACE_TEST_MODE;
    else process.env.THREE_PACE_TEST_MODE = prevTest;
  });

  async function api<T = Record<string, unknown>>(
    pathname: string,
    init?: RequestInit,
  ): Promise<{ status: number; body: T }> {
    const res = await fetch(`${srv.baseUrl}${pathname}`, {
      ...init,
      headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) },
    });
    return { status: res.status, body: (await res.json()) as T };
  }

  it("1. Safely handles undefined/null in redactSecrets, exports thinkingPresets & workflows, imports backup, and syncs aboutMeItems", async () => {
    expect(redactSecrets(undefined)).toBe("");
    expect(redactSecrets(null)).toBe("");
    expect(redactSecretsInText(undefined).text).toBe("");
    expect(redactSecretsInText(null).text).toBe("");

    // Inject a bot with undefined memoryOwnerPrivate to verify POST /api/export never throws undefined.replace
    srv.store.mutate("undef_mem_test", (snap) => {
      const b = snap.bots[0]!;
      (b as unknown as { memoryOwnerPrivate?: string }).memoryOwnerPrivate = undefined;
    });

    const expRes = await api<{
      ok: boolean;
      bundle: {
        thinkingPresets: ThinkingModulePreset[];
        workflows: WorkflowDefinition[];
        skills: SkillItem[];
      };
    }>("/api/export", {
      method: "POST",
      body: JSON.stringify({ includeOwnerPrivateMemory: true }),
    });
    expect(expRes.status).toBe(200);
    expect(expRes.body.ok).toBe(true);
    expect(Array.isArray(expRes.body.bundle.thinkingPresets)).toBe(true);
    expect(expRes.body.bundle.thinkingPresets.length).toBeGreaterThanOrEqual(1);
    expect(Array.isArray(expRes.body.bundle.workflows)).toBe(true);
    expect(expRes.body.bundle.workflows.length).toBeGreaterThanOrEqual(1);

    // Import backup into a clean workspace preserves thinkingPresets & workflows
    const impRes = await api<{
      ok: boolean;
      imported: { thinkingPresets: number; workflows: number; skills: number };
    }>("/api/data/import-backup", {
      method: "POST",
      body: JSON.stringify({
        bundle: {
          thinkingPresets: [{ id: "preset_imported_1", name: "导入预设", slotSkillMap: {}, updatedAt: Date.now() }],
          workflows: [{ id: "wf_imported_1", name: "导入工作流", steps: [], updatedAt: Date.now() }],
        },
      }),
    });
    expect(impRes.status).toBe(200);
    expect(impRes.body.imported.thinkingPresets).toBe(1);
    expect(impRes.body.imported.workflows).toBe(1);

    // Save aboutMeItems -> syncs aboutMe from enabled items and persists across loadUserSettings
    const saved = saveUserSettings(srv.store, {
      profile: {
        aboutMeItems: [
          { id: "am1", category: "identity", content: "东南亚金融科技 CTO", enabled: true },
          { id: "am2", category: "preference", content: "直接给代码与结论", enabled: true },
          { id: "am3", category: "taboo", content: "已禁用的旧偏好", enabled: false },
        ],
      },
    });
    expect(saved.profile.aboutMeItems).toHaveLength(3);
    expect(saved.profile.aboutMe).toContain("东南亚金融科技 CTO");
    expect(saved.profile.aboutMe).toContain("直接给代码与结论");
    expect(saved.profile.aboutMe).not.toContain("已禁用的旧偏好");

    const reloaded = loadUserSettings(srv.store);
    expect(reloaded.profile.aboutMeItems).toHaveLength(3);
    expect(reloaded.profile.aboutMe).toContain("东南亚金融科技 CTO");
  });

  it("2 & 3. Supports Skills CRUD, Thinking Module Presets, model-aware compilation in buildSystemContext, and orchestrated Custom Workflows", async () => {
    // Create a custom skill with model-family conditional rules
    const createSk = await api<{ ok: boolean; skill: SkillItem }>("/api/skills", {
      method: "POST",
      body: JSON.stringify({
        name: "架构精炼评审",
        description: "按模型家族适配输出风格",
        category: "架构评审",
        contentMd: "核心准则：先指出阻塞性缺陷，再给最小改动补丁。\n\n[VERBOSE_SECTION]",
        modelRules: [
          {
            id: "r_claude",
            targetType: "family",
            targetValue: "claude",
            action: "replace",
            anchorText: "[VERBOSE_SECTION]",
            replacementMd: "Claude 专属指令：使用紧凑 Markdown 表格列出风险等级。",
          },
          {
            id: "r_gpt",
            targetType: "family",
            targetValue: "gpt",
            action: "replace",
            anchorText: "[VERBOSE_SECTION]",
            replacementMd: "GPT 专属指令：禁止输出客套寒暄，严格核对文件行号。",
          },
        ],
      }),
    });
    expect(createSk.status).toBe(200);
    expect(createSk.body.skill.installed).toBe(true);
    const skillId = createSk.body.skill.id;

    // Patch skill description
    const patchSk = await api<{ ok: boolean; skill: SkillItem }>(`/api/skills/${skillId}`, {
      method: "PATCH",
      body: JSON.stringify({ description: "更新后的模型自适应评审技能" }),
    });
    expect(patchSk.body.skill.description).toBe("更新后的模型自适应评审技能");

    // Save custom thinking preset & set activeThinkingPresetId
    const presetRes = await api<{ ok: boolean; activeThinkingPresetId: string }>("/api/thinking-presets", {
      method: "POST",
      body: JSON.stringify({
        presets: [
          {
            id: "preset_custom_arch",
            name: "架构专项思维",
            slotSkillMap: { 架构评审: skillId },
            updatedAt: Date.now(),
          },
        ],
        activeThinkingPresetId: "preset_custom_arch",
      }),
    });
    expect(presetRes.status).toBe(200);
    expect(presetRes.body.activeThinkingPresetId).toBe("preset_custom_arch");

    // Equip skill on Simon (GPT) and verify buildSystemContext compiles differently for Claude vs GPT
    await api<Record<string, unknown>>("/api/bots/bot_simon", {
      method: "PATCH",
      body: JSON.stringify({ skillIds: [skillId], callPolicy: { allowOsControl: false } }),
    });

    let snap = (await api<AppBootstrapSnapshot>("/api/bootstrap")).body;
    const irisClaude = snap.bots.find((b) => b.id === "bot_iris")!;
    const simonGpt = snap.bots.find((b) => b.id === "bot_simon")!;

    // Thinking modules use progressive disclosure (v0.5.0): only a 1-line index lands in the system prompt,
    // the full (model-compiled) playbook is fetched on demand via `read_skill`.
    const thinkingIndexLine = `- [架构评审] (${skillId}): 更新后的模型自适应评审技能`;
    const claudeCtx = buildSystemContext(snap, "thr_grp_3pace_dev", irisClaude, true, null, srv.store);
    expect(claudeCtx).toContain("[Active Thinking Modules Index — Progressive Disclosure]");
    expect(claudeCtx).toContain(thinkingIndexLine);
    expect(claudeCtx).not.toContain("Claude 专属指令");
    expect(claudeCtx).not.toContain("GPT 专属指令");
    const createdSkill = snap.skills.find((s) => s.id === skillId)!;
    const claudeCompiled = compileSkillForModel(createdSkill, irisClaude.model, irisClaude.engine);
    expect(claudeCompiled).toContain("Claude 专属指令：使用紧凑 Markdown 表格列出风险等级。");
    expect(claudeCompiled).not.toContain("GPT 专属指令");

    const gptCtx = buildSystemContext(snap, "thr_bot_simon", simonGpt, false, null, srv.store);
    expect(gptCtx).toContain("[Active Thinking Modules Index — Progressive Disclosure]");
    expect(gptCtx).toContain(thinkingIndexLine);
    expect(gptCtx).toContain("[Equipped Bot Skills]");
    expect(gptCtx).toContain("GPT 专属指令：禁止输出客套寒暄");

    // Setting group.thinkingPresetId = "none" disables thinking module injection for that group
    const patchGrpNone = await api<{ ok: boolean; group: Group }>("/api/groups/grp_3pace_dev", {
      method: "PATCH",
      body: JSON.stringify({ thinkingPresetId: "none" }),
    });
    expect(patchGrpNone.body.group.thinkingPresetId).toBe("none");

    snap = (await api<AppBootstrapSnapshot>("/api/bootstrap")).body;
    const disabledGroupCtx = buildSystemContext(snap, "thr_grp_3pace_dev", irisClaude, true, null, srv.store);
    expect(disabledGroupCtx).not.toContain("[Active Thinking Modules Index — Progressive Disclosure]");
    expect(disabledGroupCtx).not.toContain(thinkingIndexLine);

    // Custom Workflow + Orchestrated Group creates TaskLineItem and triggers first step's assigned Bot
    await api("/api/workflows", {
      method: "POST",
      body: JSON.stringify({
        workflows: [
          {
            id: "wf_custom_2step",
            name: "双代理联审流水线",
            groupId: "grp_3pace_dev",
            steps: [
              { id: "s1", title: "Alex 输出交互草案", botId: "bot_alex", instruction: "先整理用户路径" },
              { id: "s2", title: "Iris 审查类型与权限", botId: "bot_iris", instruction: "核查 SQLite 事务边界" },
            ],
            updatedAt: Date.now(),
          },
        ],
      }),
    });

    await api("/api/groups/grp_3pace_dev", {
      method: "PATCH",
      body: JSON.stringify({ workflowMode: "orchestrated", activeWorkflowId: "wf_custom_2step" }),
    });

    const wfMsgRes = await api<{
      ok: boolean;
      botMessages: Message[];
      taskLine?: TaskLineItem;
    }>("/api/threads/thr_grp_3pace_dev/messages", {
      method: "POST",
      body: JSON.stringify({ text: "请推进新版思维预设面板联审" }),
    });
    expect(wfMsgRes.status).toBe(200);
    expect(wfMsgRes.body.botMessages[0]?.senderBotId).toBe("bot_alex");
    expect(wfMsgRes.body.botMessages[0]?.text).toContain("双代理联审流水线");
    expect(wfMsgRes.body.taskLine?.leadBotId).toBe("bot_alex");
    expect(wfMsgRes.body.taskLine?.steps.map((s) => s.title)).toEqual([
      "Alex 输出交互草案",
      "Iris 审查类型与权限",
    ]);

    // Delete custom skill cleans up references
    const delSk = await api<{ ok: boolean; deletedId: string }>(`/api/skills/${skillId}`, { method: "DELETE" });
    expect(delSk.status).toBe(200);
    expect(delSk.body.deletedId).toBe(skillId);
  });

  it("4. Manages Multi-Account CLI Engine Profiles with 0600 permissions, isolated env vars, and login command generation", async () => {
    const initial = await api<{ ok: boolean; engines: EngineAccountStatus[] }>("/api/engines/status");
    const codexInitial = initial.body.engines.find((e) => e.engine === "codex")!;
    expect(codexInitial.activeAccountId).toBe("default_codex");
    expect(codexInitial.accounts?.[0]?.id).toBe("default_codex");
    expect(codexInitial.accounts?.[0]?.isDefault).toBe(true);

    // Add second isolated Codex account
    const added = await api<{
      ok: boolean;
      account: EngineAccountProfile;
      loginCommand: string;
    }>("/api/engines/accounts", {
      method: "POST",
      body: JSON.stringify({
        engine: "codex",
        label: "公司团队 Pro 账号",
        apiKey: "sk-codex-team-secret-8899",
        setDefault: true,
      }),
    });
    expect(added.status).toBe(200);
    expect(added.body.ok).toBe(true);
    expect(added.body.account.label).toBe("公司团队 Pro 账号");
    expect(added.body.account.apiKeyConfigured).toBe(true);
    expect(JSON.stringify(added.body)).not.toContain("sk-codex-team-secret-8899");
    expect(added.body.loginCommand).toContain("CODEX_HOME=");
    expect(added.body.loginCommand).toContain("codex login");
    expect(fs.existsSync(added.body.account.profileDir)).toBe(true);

    const accFileMode = fs.statSync(path.join(tmpDir, "engine-accounts.json")).mode & 0o777;
    expect(accFileMode).toBe(0o600);

    // Verify isolated env resolution
    const execCtx = resolveAccountExecutionContext(tmpDir, "codex", added.body.account.id);
    expect(execCtx.env.CODEX_HOME).toBe(added.body.account.profileDir);
    expect(execCtx.env.OPENAI_API_KEY).toBe("sk-codex-team-secret-8899");

    // Launch login endpoint returns isolated CLI command without popping Terminal in test mode
    const loginRes = await api<{ ok: boolean; command: string; message: string }>(
      `/api/engines/accounts/${added.body.account.id}/login`,
      { method: "POST", body: "{}" },
    );
    expect(loginRes.status).toBe(200);
    expect(loginRes.body.ok).toBe(true);
    expect(loginRes.body.command).toContain("CODEX_HOME=");

    // Bind bot to custom account, then switch active account back and delete custom account
    await api< { ok: boolean; bot: Bot }>("/api/bots/bot_simon", {
      method: "PATCH",
      body: JSON.stringify({ accountProfileId: added.body.account.id }),
    });
    await api("/api/engines/accounts/active", {
      method: "POST",
      body: JSON.stringify({ engine: "codex", accountId: "default_codex" }),
    });

    // Cannot delete default system account
    const delDefault = await api("/api/engines/accounts/default_codex", { method: "DELETE" });
    expect(delDefault.status).toBe(400);

    // Delete custom account removes directory and unbinds bot.accountProfileId
    const delCustom = await api<{ ok: boolean; deletedId: string }>(
      `/api/engines/accounts/${added.body.account.id}`,
      { method: "DELETE" },
    );
    expect(delCustom.status).toBe(200);
    expect(fs.existsSync(added.body.account.profileDir)).toBe(false);
    const snap = (await api<AppBootstrapSnapshot>("/api/bootstrap")).body;
    expect(snap.bots.find((b) => b.id === "bot_simon")?.accountProfileId).toBeNull();
  });

  it("5. Executes read-only macOS tools immediately and guards os_open_app & os_applescript via os_control ActionCards without deadlock", async () => {
    // Read-only os_frontmost_app & os_screenshot execute immediately
    const frontRes = await api<{ ok: boolean; status: string; data: { appName: string } }>("/api/tools/invoke", {
      method: "POST",
      body: JSON.stringify({ tool: "os_frontmost_app", botId: "bot_iris" }),
    });
    expect(frontRes.status).toBe(200);
    expect(frontRes.body.ok).toBe(true);
    expect(frontRes.body.status).toBe("executed");
    expect(typeof frontRes.body.data.appName).toBe("string");

    const shotRes = await api<{ ok: boolean; status: string; data: { filePath: string; bytes: number } }>(
      "/api/tools/invoke",
      {
        method: "POST",
        body: JSON.stringify({ tool: "os_screenshot", botId: "bot_iris" }),
      },
    );
    expect(shotRes.status).toBe(200);
    expect(shotRes.body.ok).toBe(true);
    expect(fs.existsSync(shotRes.body.data.filePath)).toBe(true);
    expect(shotRes.body.data.bytes).toBeGreaterThan(0);

    // os_open_app & os_applescript are session-bound: over HTTP they require a server-signed MCP session token
    // (x-3pace-mcp-session) so a caller cannot pick another bot's os_control policy by rewriting botId.
    const unsignedOpen = await api<{ ok: boolean; code: string }>("/api/tools/invoke", {
      method: "POST",
      body: JSON.stringify({ tool: "os_open_app", botId: "bot_iris", args: { appName: "Calculator" } }),
    });
    expect(unsignedOpen.status).toBe(401);
    expect(unsignedOpen.body.code).toBe("MCP_SESSION_REQUIRED");
    const irisSessionHeaders = { [MCP_SESSION_HEADER]: issueMcpSessionToken("bot_iris", "thr_bot_iris") };

    // Mutating os_open_app & os_applescript emit ActionCard (surface: "os_control") when allowOsControl is not approved_always
    const blockedOpen = await api<{
      ok: boolean;
      status: string;
      actionCard: ActionCardPayload;
    }>("/api/tools/invoke", {
      method: "POST",
      headers: irisSessionHeaders,
      body: JSON.stringify({
        tool: "os_open_app",
        botId: "bot_iris",
        threadId: "thr_bot_iris",
        args: { appName: "Calculator" },
      }),
    });
    expect(blockedOpen.status).toBe(200);
    expect(blockedOpen.body.ok).toBe(false);
    expect(blockedOpen.body.status).toBe("confirmation_required");
    expect(blockedOpen.body.actionCard.surface).toBe("os_control");

    // Resolve with approved_always -> flips bot_iris.callPolicy.allowOsControl = true and unblocks subsequent os_open_app & os_applescript!
    const resolveRes = await api<{ ok: boolean }>(
      `/api/action-cards/${blockedOpen.body.actionCard.id}/resolve`,
      { method: "POST", body: JSON.stringify({ resolution: "approved_always" }) },
    );
    expect(resolveRes.status).toBe(200);

    const snap = (await api<AppBootstrapSnapshot>("/api/bootstrap")).body;
    expect(snap.bots.find((b) => b.id === "bot_iris")?.callPolicy.allowOsControl).toBe(true);

    const openOk = await api<{ ok: boolean; status: string; data: { appName: string; opened: boolean } }>(
      "/api/tools/invoke",
      {
        method: "POST",
        headers: irisSessionHeaders,
        body: JSON.stringify({
          tool: "os_open_app",
          botId: "bot_iris",
          args: { appName: "Calculator" },
        }),
      },
    );
    expect(openOk.body.ok).toBe(true);
    expect(openOk.body.status).toBe("executed");
    expect(openOk.body.data.opened).toBe(true);

    const scriptOk = await api<{ ok: boolean; status: string; data: { executed: boolean } }>("/api/tools/invoke", {
      method: "POST",
      headers: irisSessionHeaders,
      body: JSON.stringify({
        tool: "os_applescript",
        botId: "bot_iris",
        args: { script: 'return "hello"' },
      }),
    });
    expect(scriptOk.body.ok).toBe(true);
    expect(scriptOk.body.status).toBe("executed");
    expect(scriptOk.body.data.executed).toBe(true);
  });

  it("6. Runs Model Lab Live Arena in parallel, compiles model-specific skill rules, streams local OpenAI mock, and updates benchmark counters", async () => {
    const mockOpenAi = http.createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(Buffer.from(c));
      const payload = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
        model: string;
        messages: Array<{ role: string; content: string }>;
      };
      const sysMsg = payload.messages.find((m) => m.role === "system")?.content ?? "";
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.write(
        `data: ${JSON.stringify({
          choices: [{ delta: { content: `LiveMock[${payload.model}] sysLen=${sysMsg.length}` } }],
        })}\n\n`,
      );
      res.write("data: [DONE]\n\n");
      res.end();
    });
    await new Promise<void>((r) => mockOpenAi.listen(0, "127.0.0.1", () => r()));
    const mockPort = (mockOpenAi.address() as AddressInfo).port;

    try {
      const accRes = await api<{ account: EngineAccountProfile }>("/api/engines/accounts", {
        method: "POST",
        body: JSON.stringify({
          engine: "openai",
          label: "Local Arena Mock",
          apiKey: "sk-arena-mock-key",
          baseUrl: `http://127.0.0.1:${mockPort}/v1`,
        }),
      });

      const snapBefore = (await api<AppBootstrapSnapshot>("/api/bootstrap")).body;
      const opusBefore = snapBefore.models.find((m) => m.model === "claude-opus-4-6")!.localTasksCount;

      const arenaRes = await api<{
        ok: boolean;
        results: Array<{
          id: string;
          engine: string;
          model: string;
          compiledSkillPreview?: string;
          output: string;
          durationMs: number;
          charCount: number;
          ok: boolean;
        }>;
      }>("/api/model-lab/arena", {
        method: "POST",
        body: JSON.stringify({
          prompt: "审查这段结算写入逻辑的幂等性风险",
          skillId: "sk_sp_brainstorming",
          candidates: [
            { id: "c1", engine: "claude", model: "claude-opus-4-6", label: "Claude Opus 4.6" },
            {
              id: "c2",
              engine: "openai",
              model: "gpt-4.1-mini",
              label: "GPT-4.1 Mini (Live Mock)",
              accountProfileId: accRes.body.account.id,
            },
          ],
        }),
      });

      expect(arenaRes.status).toBe(200);
      expect(arenaRes.body.ok).toBe(true);
      expect(arenaRes.body.results).toHaveLength(2);

      const claudeRes = arenaRes.body.results.find((r) => r.id === "c1")!;
      const gptRes = arenaRes.body.results.find((r) => r.id === "c2")!;
      expect(claudeRes.ok).toBe(true);
      expect(claudeRes.compiledSkillPreview).toContain("Claude 适配");
      expect(claudeRes.compiledSkillPreview).not.toContain("GPT 适配");
      expect(claudeRes.charCount).toBeGreaterThan(0);

      expect(gptRes.ok).toBe(true);
      expect(gptRes.compiledSkillPreview).toContain("GPT 适配");
      expect(gptRes.output).toContain("LiveMock[gpt-4.1-mini]");
      expect(gptRes.durationMs).toBeGreaterThan(0);

      const snapAfter = (await api<AppBootstrapSnapshot>("/api/bootstrap")).body;
      const opusAfter = snapAfter.models.find((m) => m.model === "claude-opus-4-6")!.localTasksCount;
      expect(opusAfter).toBe(opusBefore + 1);
    } finally {
      await new Promise<void>((r) => mockOpenAi.close(() => r()));
    }
  });

  it("7. Enforces clean Chinese presets, Core Workflow Rhythms, Project NormDocs sync, Group Model Routing, and Read-Only Parallel Discussion", async () => {
    const boot = (await api<AppBootstrapSnapshot>("/api/bootstrap")).body;

    // Zero "Superpowers" in built-in skills & presets; clean built-in preset ("全能默认") + all 10 skill slots with claude/gpt/gemini/grok rules
    expect(boot.skills.every((s) => !s.name.toLowerCase().includes("superpowers"))).toBe(true);
    expect(boot.skills.every((s) => !s.author.toLowerCase().includes("superpowers"))).toBe(true);
    expect(boot.thinkingPresets?.map((p) => p.id)).toEqual(["preset_all_in"]);
    expect(boot.thinkingPresets?.map((p) => p.name)).toEqual(["全能默认"]);
    const allInPreset = boot.thinkingPresets!.find((p) => p.id === "preset_all_in")!;
    expect(Object.keys(allInPreset.slotSkillMap)).toHaveLength(12);
    const expectedSlotSkills = [
      "sk_builtin_frontend",
      "sk_builtin_backend",
      "sk_builtin_mobile",
      "sk_builtin_ui_design",
      "sk_sp_planning",
      "sk_sp_brainstorming",
      "sk_sp_debugging",
      "sk_sp_tdd",
      "sk_sp_verification",
      "sk_sp_code_review",
      "sk_builtin_docs",
      "sk_builtin_research_ops",
    ];
    for (const skId of expectedSlotSkills) {
      const sk = boot.skills.find((s) => s.id === skId);
      expect(sk, `Missing built-in skill ${skId}`).toBeDefined();
      const families = new Set((sk?.modelRules ?? []).filter((r) => r.targetType === "family").map((r) => r.targetValue));
      expect(families.has("claude"), `${skId} missing claude rule`).toBe(true);
      expect(families.has("gpt"), `${skId} missing gpt rule`).toBe(true);
      expect(families.has("gemini"), `${skId} missing gemini rule`).toBe(true);
      expect(families.has("grok"), `${skId} missing grok rule`).toBe(true);
    }

    // Persist customThinkingCategories via POST /api/thinking-presets
    const catSave = await api<{ ok: boolean; customThinkingCategories: string[] }>("/api/thinking-presets", {
      method: "POST",
      body: JSON.stringify({ customThinkingCategories: ["风控清算", "区块链审计"] }),
    });
    expect(catSave.status).toBe(200);
    expect(catSave.body.customThinkingCategories).toEqual(["风控清算", "区块链审计"]);

    // GET & POST /api/core-workflows
    const cwGet = await api<{ ok: boolean; coreWorkflows: CoreWorkflowRhythm[] }>("/api/core-workflows");
    expect(cwGet.status).toBe(200);
    expect(cwGet.body.coreWorkflows.map((w) => w.id)).toEqual([
      "smart",
      "fast-direct",
      "daily",
      "parallel",
      "pool",
      "blind-pk",
    ]);

    const updatedRhythms: CoreWorkflowRhythm[] = [
      ...cwGet.body.coreWorkflows,
      {
        id: "strict-sdd",
        builtIn: false,
        name: "规格先行",
        description: "先写契约再编码",
        workMode: "solo",
        execution: "sdd",
        defaultEffort: "high",
        dispatchStrategy: "auto",
        modelTier: "heavy",
        verification: "independent_review",
      },
    ];
    const cwPost = await api<{ ok: boolean; coreWorkflows: CoreWorkflowRhythm[] }>("/api/core-workflows", {
      method: "POST",
      body: JSON.stringify({ coreWorkflows: updatedRhythms }),
    });
    expect(cwPost.status).toBe(200);
    expect(cwPost.body.coreWorkflows).toHaveLength(7);

    // Project normDocs initialization, sharedMarkdown sync, and injection into buildSystemContext
    const patchProj = await api<{ ok: boolean; project: Project }>("/api/projects/proj_3pace", {
      method: "PATCH",
      body: JSON.stringify({
        normDocs: [
          {
            id: "norm_3p_mem",
            slot: "项目记忆",
            title: "3pace 核心记忆",
            content: "核心红线：本地 SQLite WAL 优先，严禁静默失败。",
            alwaysLoad: true,
            order: 0,
            updatedAt: Date.now(),
          },
          {
            id: "norm_3p_ui",
            slot: "设计规范",
            title: "瑞士单色视觉规范",
            content: "界面遵循 4px 网格与克制单色对比。",
            alwaysLoad: true,
            order: 1,
            updatedAt: Date.now(),
          },
        ],
      }),
    });
    expect(patchProj.status).toBe(200);
    expect(patchProj.body.project.sharedMarkdown).toBe("核心红线：本地 SQLite WAL 优先，严禁静默失败。");

    const refreshedSnap = (await api<AppBootstrapSnapshot>("/api/bootstrap")).body;
    const iris = refreshedSnap.bots.find((b) => b.id === "bot_iris")!;
    const sysCtx = buildSystemContext(refreshedSnap, "thr_grp_3pace_dev", iris, true, null, srv.store);
    expect(sysCtx).toContain("[Project: 3pace — Norms & Memory]");
    expect(sysCtx).toContain("### [设计规范] 瑞士单色视觉规范");

    // Group recipientRouting: "model:claude-opus-4-6" vs "model:gpt-5.4" & "by_member" replyToId
    // Note: grp_3pace_dev has bot_iris (claude-opus-4-6) and bot_alex (gpt-5.4)
    const modelRouteGpt = await api<{ ok: boolean; botMessages: Message[] }>(
      "/api/threads/thr_grp_3pace_dev/messages",
      {
        method: "POST",
        body: JSON.stringify({
          text: "请用 GPT 模型评估一下交互层级",
          recipientRouting: "model:gpt-5.4",
          rhythmId: "daily",
        }),
      },
    );
    expect(modelRouteGpt.status).toBe(200);
    expect(modelRouteGpt.body.botMessages[0]?.senderBotId).toBe("bot_alex");
    expect(modelRouteGpt.body.botMessages[0]?.text).toContain("日常任务");

    const alexReplyId = modelRouteGpt.body.botMessages[0]!.id;
    // In grp_3pace_dev defaultResponder is bot_iris, but replying to bot_alex under "by_member" routes to bot_alex!
    const replyRoute = await api<{ ok: boolean; botMessages: Message[] }>(
      "/api/threads/thr_grp_3pace_dev/messages",
      {
        method: "POST",
        body: JSON.stringify({
          text: "顺着你刚才的思路继续展开",
          replyToId: alexReplyId,
          recipientRouting: "by_member",
        }),
      },
    );
    expect(replyRoute.status).toBe(200);
    expect(replyRoute.body.botMessages[0]?.senderBotId).toBe("bot_alex");

    // Read-Only Discussion Channel:
    // 1) Forbids sheet writes even when message asks to "居中对齐" with a sheet capsule
    // 2) style: "parallel" dispatches >=2 group member Bots (Simon & Mingo in grp_ops)
    const parallelDisc = await api<{
      ok: boolean;
      botMessages: Message[];
      reviewDiff: unknown;
    }>("/api/threads/thr_grp_ops/messages", {
      method: "POST",
      body: JSON.stringify({
        text: "如果把这张表居中对齐并调整公式，各自评估有什么风险？",
        contextCapsule: { targetKind: "sheet", targetId: "doc_va_sheet", title: "线下VA账本" },
        discussion: { enabled: true, style: "parallel", thinking: "medium" },
      }),
    });
    expect(parallelDisc.status).toBe(200);
    expect(parallelDisc.body.reviewDiff).toBeNull();
    expect(parallelDisc.body.botMessages.length).toBeGreaterThanOrEqual(2);
    const responderIds = parallelDisc.body.botMessages.map((m) => m.senderBotId);
    expect(responderIds).toContain("bot_simon");
    expect(responderIds).toContain("bot_mingo");
    expect(parallelDisc.body.botMessages[0]?.text).toContain("只读讨论模式");
  });
});
