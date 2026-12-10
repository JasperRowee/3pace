import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import type { ActionCardPayload, Bot, Group } from "@3pace/shared";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  THREEPACE_PLATFORM_HANDBOOK,
  buildSplitPromptContext,
  resolveTurnWorkflowSnapshot,
} from "../ai/runner.ts";
import { buildDiscussionDirective, dispatchBotToThread } from "../chat-engine.ts";
import { type RunningThreePaceServer, startThreePaceServer } from "../index.ts";
import { resolveActionCardApproverLabel, resolveGroupApprovalPolicy } from "../permissions.ts";
import {
  type LiveBrowserScreenshotResult,
  type LiveBrowserStatus,
  resolveChromeExecutablePath,
  stopLiveBrowser,
  validateBrowserUrl,
} from "../runtime/live-browser.ts";
import { TOOL_DESCRIPTORS, invokeRegisteredTool } from "../tool-registry.ts";

const tempDirs: string[] = [];
const runningServers: RunningThreePaceServer[] = [];
const extraHttpServers: http.Server[] = [];

// Hermetic live-browser isolation: when the suite is launched from inside a running 3pace
// desktop app, THREE_PACE_ELECTRON_BRIDGE_URL/TOKEN are inherited and launch/stop calls would be
// proxied to that real app's Electron browser instead of a test-owned Chrome. Likewise the
// profile registry defaults to ~/.3pace/browser-profiles.json. Strip/redirect both for every test.
const origBridgeUrl = process.env.THREE_PACE_ELECTRON_BRIDGE_URL;
const origBridgeToken = process.env.THREE_PACE_ELECTRON_BRIDGE_TOKEN;
const origProfilesPath = process.env.THREE_PACE_BROWSER_PROFILES_PATH;
const browserRegistryDir = fs.mkdtempSync(path.join(os.tmpdir(), "3pace-v033-browser-registry-"));

// Real Chrome is an external prerequisite: resolved once so the live E2E is skipped (visibly) only
// when no Chrome/Chromium binary exists, and runs fully asserting whenever one is available.
const chromePath = resolveChromeExecutablePath();

beforeEach(() => {
  delete process.env.THREE_PACE_ELECTRON_BRIDGE_URL;
  delete process.env.THREE_PACE_ELECTRON_BRIDGE_TOKEN;
  process.env.THREE_PACE_BROWSER_PROFILES_PATH = path.join(browserRegistryDir, "browser-profiles.json");
});

afterAll(() => {
  if (origBridgeUrl === undefined) delete process.env.THREE_PACE_ELECTRON_BRIDGE_URL;
  else process.env.THREE_PACE_ELECTRON_BRIDGE_URL = origBridgeUrl;
  if (origBridgeToken === undefined) delete process.env.THREE_PACE_ELECTRON_BRIDGE_TOKEN;
  else process.env.THREE_PACE_ELECTRON_BRIDGE_TOKEN = origBridgeToken;
  if (origProfilesPath === undefined) delete process.env.THREE_PACE_BROWSER_PROFILES_PATH;
  else process.env.THREE_PACE_BROWSER_PROFILES_PATH = origProfilesPath;
  fs.rmSync(browserRegistryDir, { recursive: true, force: true });
});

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
  await stopLiveBrowser().catch(() => {});
  while (extraHttpServers.length > 0) {
    const srv = extraHttpServers.pop()!;
    await new Promise<void>((resolve) => srv.close(() => resolve()));
  }
  while (runningServers.length > 0) {
    const srv = runningServers.pop()!;
    await srv.close();
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("3pace v0.3.3 Server Upgrade: Read/Write Framing, Approval Friction Release & Real Chrome CDP Live Browser", () => {
  it("1. Read-Only (discuss) framing explicitly distinguishes turn-level read-only mode from real underlying write capabilities", async () => {
    const dataDir = makeTempDir("3pace-v033-discuss-");
    const srv = await startThreePaceServer({ port: 0, dataDir });
    runningServers.push(srv);

    // Handbook framing distinguishes turn mode from real capability
    expect(THREEPACE_PLATFORM_HANDBOOK).toContain("turn-level read-only mode");
    expect(THREEPACE_PLATFORM_HANDBOOK).toContain("never falsely claim you lack permissions");

    // buildDiscussionDirective explicitly preserves real capability awareness
    const directive = buildDiscussionDirective({ enabled: true, style: "free" });
    expect(directive).toContain("只读模式");
    expect(directive).toContain("你依然保留你本机/项目的真实读写与执行能力");
    expect(directive).toContain("绝不可谎称自己没有权限");

    // Create a Bot and Group in the fresh workspace, then inspect buildSplitPromptContext in discuss mode
    const botRes = await api<{ ok: boolean; bot: Bot }>(srv.baseUrl, "/api/bots", {
      method: "POST",
      body: JSON.stringify({ name: "Analyst", title: "Engineer", engine: "claude", model: "claude-sonnet-4-5" }),
    });
    const grpRes = await api<{ ok: boolean; group: Group; threadId: string }>(srv.baseUrl, "/api/groups", {
      method: "POST",
      body: JSON.stringify({ name: "Discuss Room", memberBotIds: [botRes.body.bot.id] }),
    });
    const snap = srv.store.getSnapshot();
    const bot = snap.bots.find((b) => b.id === botRes.body.bot.id)!;
    const wfSnap = resolveTurnWorkflowSnapshot(snap, grpRes.body.threadId, { workflowTopMode: "discuss" });
    const split = buildSplitPromptContext(
      snap,
      grpRes.body.threadId,
      bot,
      true,
      undefined,
      srv.store,
      wfSnap,
    );
    expect(split.systemPrompt).toContain("你依然保留你本机/项目的真实读写与执行能力");
    expect(split.systemPrompt).toContain("绝不可谎称自己没有权限");
  });

  it("2. Group.approvalPolicy persists (auto_internal default vs strict), internal doc/group-post passes under auto_internal, while confirm Poteto guardrail & strict still gate with requester routing", async () => {
    const dataDir = makeTempDir("3pace-v033-approval-");
    const srv = await startThreePaceServer({ port: 0, dataDir });
    runningServers.push(srv);

    const bot1Res = await api<{ ok: boolean; bot: Bot }>(srv.baseUrl, "/api/bots", {
      method: "POST",
      body: JSON.stringify({ name: "Builder", title: "Engineer", engine: "claude", model: "claude-sonnet-4-5" }),
    });
    const bot2Res = await api<{ ok: boolean; bot: Bot }>(srv.baseUrl, "/api/bots", {
      method: "POST",
      body: JSON.stringify({ name: "Helper", title: "QA", engine: "claude", model: "claude-sonnet-4-5" }),
    });
    const docRes = await api<{ ok: boolean; doc: { id: string; title: string } }>(srv.baseUrl, "/api/docs", {
      method: "POST",
      body: JSON.stringify({ title: "Project Notes", kind: "doc", content: "# Notes\n" }),
    });
    const snap0 = srv.store.getSnapshot();
    const bot = snap0.bots.find((b) => b.id === bot1Res.body.bot.id)!;
    const secondBot = snap0.bots.find((b) => b.id === bot2Res.body.bot.id)!;
    const doc = docRes.body.doc;

    // Create a group -> defaults to approvalPolicy = "auto_internal"
    const createdGroup = await api<{ ok: boolean; group: Group; threadId: string }>(
      srv.baseUrl,
      "/api/groups",
      {
        method: "POST",
        body: JSON.stringify({
          name: "v033 Approval Room",
          memberBotIds: [...new Set([bot.id, secondBot.id])],
        }),
      },
    );
    expect(createdGroup.status).toBe(200);
    expect(createdGroup.body.group.approvalPolicy).toBe("auto_internal");
    expect(resolveGroupApprovalPolicy(createdGroup.body.group)).toBe("auto_internal");

    // Under auto_internal: internal doc edit executes cleanly with ZERO ActionCard friction
    const docEditRes = invokeRegisteredTool(srv.store, {
      tool: "doc_edit",
      botId: bot.id,
      threadId: createdGroup.body.threadId,
      args: {
        docId: doc.id,
        append: "\n- v0.3.3 auto_internal verified",
        summary: "routine doc update",
      },
    });
    expect(docEditRes.ok).toBe(true);
    expect(docEditRes.status).toBe("executed");
    expect(docEditRes.actionCard).toBeUndefined();

    // Under auto_internal: internal 3pace group post/dispatch executes cleanly with ZERO friction
    const dispatchRes = dispatchBotToThread(srv.store, {
      fromBotId: bot.id,
      targetGroupId: createdGroup.body.group.id,
      text: "汇报进度：文档更新已完成",
    });
    expect(dispatchRes.ok).toBe(true);

    // Patch group to approvalPolicy = "strict" -> persists & gates mutating doc_edit with business scope + requester
    const patchedStrict = await api<{ ok: boolean; group: Group }>(
      srv.baseUrl,
      `/api/groups/${createdGroup.body.group.id}`,
      {
        method: "PATCH",
        body: JSON.stringify({ approvalPolicy: "strict" }),
      },
    );
    expect(patchedStrict.status).toBe(200);
    expect(patchedStrict.body.group.approvalPolicy).toBe("strict");

    const strictWf = resolveTurnWorkflowSnapshot(srv.store.getSnapshot(), createdGroup.body.threadId);
    expect(strictWf.approvalMode).toBe("on");

    const strictDocEdit = invokeRegisteredTool(srv.store, {
      tool: "doc_edit",
      botId: bot.id,
      callerUserId: snap0.me.id,
      threadId: createdGroup.body.threadId,
      args: {
        docId: doc.id,
        append: "\n- strict check",
        summary: "strict mode edit",
      },
    });
    expect(strictDocEdit.ok).toBe(false);
    expect(strictDocEdit.status).toBe("confirmation_required");
    const strictCard = strictDocEdit.actionCard as ActionCardPayload;
    expect(strictCard.approvalScope).toBe("business");
    expect(strictCard.requesterUserId).toBe(snap0.me.id);
    expect(resolveActionCardApproverLabel(strictCard, srv.store.getSnapshot())).toBe(snap0.me.name || "我");

    // Switch back to auto_internal, add a "confirm" Poteto guardrail -> MUST still gate!
    await api(srv.baseUrl, `/api/groups/${createdGroup.body.group.id}`, {
      method: "PATCH",
      body: JSON.stringify({ approvalPolicy: "auto_internal" }),
    });

    srv.store.mutate("add_confirm_guardrail", (snap) => {
      const targetBot = snap.bots.find((b) => b.id === bot.id)!;
      targetBot.callPolicy.customGuardrails = [
        ...(targetBot.callPolicy.customGuardrails ?? []),
        {
          id: "gr_confirm_release",
          name: "发布前确认",
          pattern: "release-notes",
          policy: "confirm",
          kind: "hard_block",
          enabled: true,
          createdAt: Date.now(),
        },
      ];
    });

    const guardedEdit = invokeRegisteredTool(srv.store, {
      tool: "doc_edit",
      botId: bot.id,
      threadId: createdGroup.body.threadId,
      args: {
        docId: doc.id,
        append: "\n- release-notes draft",
        summary: "update release-notes",
      },
    });
    expect(guardedEdit.ok).toBe(false);
    expect(guardedEdit.status).toBe("confirmation_required");
    expect(guardedEdit.actionCard).toBeDefined();

    // Verify asset_security approver label resolves to Bot owner
    const assetCard: ActionCardPayload = {
      id: "card_asset_test",
      kind: "permission_confirm",
      status: "pending",
      botId: bot.id,
      botName: bot.name,
      surface: "os_control",
      targetName: "Terminal",
      actionSummary: "OS control test",
      approvalScope: "asset_security",
      requesterUserId: "friend_external",
      requesterName: "Alice",
    };
    expect(resolveActionCardApproverLabel(assetCard, srv.store.getSnapshot())).toBe(snap0.me.name || "我");

    const businessCard: ActionCardPayload = {
      ...assetCard,
      id: "card_biz_test",
      kind: "execution_plan",
      approvalScope: "business",
      requesterUserId: "friend_external",
      requesterName: "Alice",
    };
    expect(resolveActionCardApproverLabel(businessCard, srv.store.getSnapshot())).toBe("Alice");
  });

  it("3. AI-to-AI downstream workflow autonomy: dispatchBotToThread accepts handoffWorkflowMode discuss | execute", async () => {
    const dataDir = makeTempDir("3pace-v033-handoff-");
    const srv = await startThreePaceServer({ port: 0, dataDir });
    runningServers.push(srv);

    const botARes = await api<{ ok: boolean; bot: Bot }>(srv.baseUrl, "/api/bots", {
      method: "POST",
      body: JSON.stringify({ name: "LeadA", title: "Lead", engine: "claude", model: "claude-sonnet-4-5" }),
    });
    const botBRes = await api<{ ok: boolean; bot: Bot }>(srv.baseUrl, "/api/bots", {
      method: "POST",
      body: JSON.stringify({ name: "WorkerB", title: "Reviewer", engine: "claude", model: "claude-sonnet-4-5" }),
    });
    const botA = botARes.body.bot;
    const botB = botBRes.body.bot;

    const grp = await api<{ ok: boolean; group: Group; threadId: string }>(srv.baseUrl, "/api/groups", {
      method: "POST",
      body: JSON.stringify({ name: "Handoff Room", memberBotIds: [botA.id, botB.id] }),
    });

    const capturedPrompts: Array<{ mode: string; userPrompt: string; systemContext: string }> = [];

    // 1) Discuss handoff -> injects read-only framing + preserves real capability awareness
    const discussDone = new Promise<void>((resolve) => {
      const res = dispatchBotToThread(srv.store, {
        fromBotId: botA.id,
        targetGroupId: grp.body.group.id,
        text: `@${botB!.name} 请调研一下当前架构边界（只读）`,
        handoffWorkflowMode: "discuss",
        customRunner: async (ctx) => {
          capturedPrompts.push({
            mode: "discuss",
            userPrompt: ctx.userPrompt,
            systemContext: ctx.systemContext,
          });
          resolve();
          return "已完成只读调研";
        },
      });
      expect(res.ok).toBe(true);
      expect(res.handoffWorkflowMode).toBe("discuss");
    });
    await discussDone;

    // 2) Execute handoff -> marks downstream subtask writable/executable
    const executeDone = new Promise<void>((resolve) => {
      const res = dispatchBotToThread(srv.store, {
        fromBotId: botA.id,
        targetGroupId: grp.body.group.id,
        text: `@${botB!.name} 请直接落地实现该模块`,
        handoffWorkflowMode: "execute",
        customRunner: async (ctx) => {
          capturedPrompts.push({
            mode: "execute",
            userPrompt: ctx.userPrompt,
            systemContext: ctx.systemContext,
          });
          resolve();
          return "已完成编码实现";
        },
      });
      expect(res.ok).toBe(true);
      expect(res.handoffWorkflowMode).toBe("execute");
    });
    await executeDone;

    const discussCapture = capturedPrompts.find((p) => p.mode === "discuss")!;
    expect(discussCapture.userPrompt).toContain("只读模式");
    expect(discussCapture.userPrompt).toContain("绝不可谎称自己没有权限");
    expect(discussCapture.systemContext).toContain("本轮只读模式说明");

    const execCapture = capturedPrompts.find((p) => p.mode === "execute")!;
    expect(execCapture.userPrompt).toContain("AI-to-AI Handoff Mode: execute");

    // 3) HTTP endpoint POST /api/bots/:botId/dispatch also accepts handoffWorkflowMode
    const httpDispatch = await api<{ ok: boolean; handoffWorkflowMode?: string }>(
      srv.baseUrl,
      `/api/bots/${botA.id}/dispatch`,
      {
        method: "POST",
        body: JSON.stringify({
          targetGroupId: grp.body.group.id,
          text: `@${botB.name} HTTP 派单只读审查`,
          handoffWorkflowMode: "discuss",
        }),
      },
    );
    expect(httpDispatch.status).toBe(200);
    expect(httpDispatch.body.ok).toBe(true);
    expect(httpDispatch.body.handoffWorkflowMode).toBe("discuss");
  });

  it("4a. Live Browser tools are registered and the URL validator blocks dangerous protocols", () => {
    // Verify browser tools are registered in TOOL_DESCRIPTORS
    const toolNames = TOOL_DESCRIPTORS.map((t) => t.name);
    expect(toolNames).toContain("browser_navigate");
    expect(toolNames).toContain("browser_screenshot");
    expect(toolNames).toContain("browser_click");
    expect(toolNames).toContain("browser_type");

    // Verify URL validator blocks file:// and javascript:
    expect(validateBrowserUrl("file:///etc/passwd").ok).toBe(false);
    expect(validateBrowserUrl("javascript:alert(1)").ok).toBe(false);
    expect(validateBrowserUrl("http://127.0.0.1:19300").ok).toBe(true);
  });

  it.skipIf(!chromePath)("4. Real Chrome + CDP Live Browser E2E: launch -> navigate -> screenshot (>1KB) -> click & type -> verify DOM/title updated -> stop cleanly", async () => {
    // Start local ephemeral HTTP test page with clickable button & input that updates document.title
    const htmlPage = `<!doctype html>
<html>
<head><meta charset="utf-8"><title>Initial Live Page</title></head>
<body style="margin:0;padding:24px;font-family:sans-serif;background:#111827;color:#f9fafb;">
  <h1 style="margin:0 0 16px 0;">3pace CDP Test</h1>
  <input id="box" type="text" style="position:fixed;left:40px;top:100px;width:260px;height:40px;font-size:18px;" />
  <button id="btn" style="position:fixed;left:40px;top:170px;width:160px;height:44px;font-size:16px;"
    onclick="document.title='Clicked:' + document.getElementById('box').value;">Apply</button>
  <script>
    const box = document.getElementById('box');
    box.addEventListener('input', () => {
      document.title = 'Typed:' + box.value;
    });
  </script>
</body>
</html>`;

    const testHttp = http.createServer((_req, res) => {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(htmlPage);
    });
    extraHttpServers.push(testHttp);
    await new Promise<void>((resolve) => testHttp.listen(0, "127.0.0.1", () => resolve()));
    const testPort = (testHttp.address() as AddressInfo).port;
    const testPageUrl = `http://127.0.0.1:${testPort}/`;

    const dataDir = makeTempDir("3pace-v033-browser-");
    const profileDir = path.join(dataDir, "test-chrome-profile");
    const srv = await startThreePaceServer({ port: 0, dataDir });
    runningServers.push(srv);

    // 1. Launch real Chrome (headless: true for automated test)
    const launchRes = await api<LiveBrowserStatus>(srv.baseUrl, "/api/browser/launch", {
      method: "POST",
      body: JSON.stringify({ headless: true, profileDir }),
    });
    expect(launchRes.status).toBe(200);
    expect(launchRes.body.ok).toBe(true);
    expect(launchRes.body.running).toBe(true);
    expect(launchRes.body.profileDir).toBe(profileDir);
    expect(typeof launchRes.body.port).toBe("number");

    // 2. Reject dangerous protocol via HTTP route
    const badNav = await api<LiveBrowserStatus>(srv.baseUrl, "/api/browser/navigate", {
      method: "POST",
      body: JSON.stringify({ url: "file:///etc/hosts" }),
    });
    expect(badNav.status).toBe(400);
    expect(badNav.body.ok).toBe(false);

    // 3. Navigate to local ephemeral HTTP server
    const navRes = await api<LiveBrowserStatus>(srv.baseUrl, "/api/browser/navigate", {
      method: "POST",
      body: JSON.stringify({ url: testPageUrl }),
    });
    // diagnostics: on failure the message carries the route payload (CDP error, running, port, profile)
    expect(navRes.status, `navigate failed: ${JSON.stringify(navRes.body)}`).toBe(200);
    expect(navRes.body.ok).toBe(true);
    expect(navRes.body.title).toBe("Initial Live Page");

    // 4. Capture real JPEG screenshot (>1KB)
    const shotRes = await api<LiveBrowserScreenshotResult>(
      srv.baseUrl,
      "/api/browser/screenshot?format=jpeg&quality=80",
    );
    expect(shotRes.status).toBe(200);
    expect(shotRes.body.ok).toBe(true);
    expect(shotRes.body.dataUrl).toMatch(/^data:image\/jpeg;base64,/);
    const b64Payload = (shotRes.body.dataUrl ?? "").replace(/^data:image\/jpeg;base64,/, "");
    expect(Buffer.from(b64Payload, "base64").length).toBeGreaterThan(1024);

    // 5. Click input box (left:40..300, top:100..140 -> center 120, 120), type text, click button (center 110, 190)
    const clickInput = await api<LiveBrowserStatus>(srv.baseUrl, "/api/browser/action", {
      method: "POST",
      body: JSON.stringify({ action: "click", x: 120, y: 120 }),
    });
    expect(clickInput.status).toBe(200);
    expect(clickInput.body.ok).toBe(true);

    const typeRes = await api<LiveBrowserStatus>(srv.baseUrl, "/api/browser/action", {
      method: "POST",
      body: JSON.stringify({ action: "type", text: "Hello3pace" }),
    });
    expect(typeRes.status).toBe(200);
    expect(typeRes.body.ok).toBe(true);

    const clickBtn = await api<LiveBrowserStatus>(srv.baseUrl, "/api/browser/action", {
      method: "POST",
      body: JSON.stringify({ action: "click", x: 110, y: 190 }),
    });
    expect(clickBtn.status).toBe(200);
    expect(clickBtn.body.ok).toBe(true);

    // Verify page title updated via real DOM interaction!
    const verifyShot = await api<LiveBrowserScreenshotResult>(srv.baseUrl, "/api/browser/screenshot");
    expect(verifyShot.status).toBe(200);
    expect(verifyShot.body.title).toBe("Clicked:Hello3pace");

    // 6. Stop cleanly
    const stopRes = await api<{ ok: boolean; stopped: boolean }>(srv.baseUrl, "/api/browser/stop", {
      method: "POST",
      body: JSON.stringify({}),
    });
    expect(stopRes.status).toBe(200);
    expect(stopRes.body.ok).toBe(true);
    expect(stopRes.body.stopped).toBe(true);

    const statusAfter = await api<LiveBrowserStatus>(srv.baseUrl, "/api/browser/status");
    expect(statusAfter.status).toBe(200);
    expect(statusAfter.body.running).toBe(false);
  }, 30_000);
});
