import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  addEngineAccount,
  buildEngineLoginCommand,
  clearLiveQuotaCache,
  deleteEngineAccount,
  detectProfileDirAuthenticated,
  invalidateLiveQuotaCache,
  launchEngineAccountLogin,
  updateEngineAccount,
} from "../ai/engines.ts";
import {
  PROVIDER_TIMEOUT_MS,
  getCachedLiveQuota,
  setCachedLiveQuota,
  type LiveProviderQuotaSnapshot,
} from "../ai/quota-live.ts";
import { syncToolEventToTaskLineInDraft } from "../ai/runner.ts";
import { parseCliEvent } from "../ai/stream-exec.ts";
import { ThreePaceStore } from "../db.ts";
import { rewriteMiniAppProxyHtml } from "../routes-p2p-miniapp.ts";
import {
  DEFAULT_SCRIPT_ROUTINE_TIMEOUT_MS,
  createScriptRoutine,
  patchScriptRoutine,
  runScriptRoutine,
} from "../runtime/script-routines.ts";

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

describe("v0.5.1 Wave 1 server fixes", () => {
  const dirsToCleanup: string[] = [];

  beforeEach(() => {
    process.env.THREE_PACE_TEST_MODE = "1";
    process.env.THREE_PACE_DEMO_SEED = "1";
    clearLiveQuotaCache();
  });

  afterEach(() => {
    clearLiveQuotaCache();
    for (const d of dirsToCleanup.splice(0)) {
      fs.rmSync(d, { recursive: true, force: true });
    }
  });

  it("1. rewriteMiniAppProxyHtml rewrites fetch(new URL(...)) and bare relative paths with ?token=", () => {
    const proxyBase = "/api/mini-apps/app_chart/proxy";
    const token = "tok_wave1_abc";
    const html = rewriteMiniAppProxyHtml(
      "<!doctype html><html><head><title>Chart</title></head><body>ok</body></html>",
      proxyBase,
      token,
    );

    const scriptMatch = html.match(/<script>([\s\S]*?)<\/script>/);
    expect(scriptMatch?.[1]).toBeTruthy();

    const capturedFetchInputs: unknown[] = [];
    const origin = "http://127.0.0.1:4310";
    const baseURI = `${origin}${proxyBase}/`;

    function FakeXHR() {}
    FakeXHR.prototype.open = function open() {};

    const sandboxWindow: Record<string, unknown> = {
      location: { origin },
      fetch: (input: unknown) => {
        capturedFetchInputs.push(input);
        return Promise.resolve({ ok: true, status: 200, json: async () => ({}) });
      },
      XMLHttpRequest: FakeXHR,
    };

    const ctx = vm.createContext({
      window: sandboxWindow,
      document: { baseURI, visibilityState: "visible" },
      navigator: {},
      URL,
      Request,
      XMLHttpRequest: FakeXHR,
      encodeURIComponent,
      setInterval,
      clearInterval,
    });

    vm.runInContext(scriptMatch![1]!, ctx);

    const shimmedFetch = sandboxWindow.fetch as (input: unknown) => Promise<unknown>;

    // 1a. fetch(new URL("data/m30.json", document.baseURI)) -> appends ?token=
    void shimmedFetch(new URL("data/m30.json", baseURI));
    expect(capturedFetchInputs).toHaveLength(1);
    const firstArg = capturedFetchInputs[0];
    expect(firstArg instanceof URL).toBe(true);
    expect((firstArg as URL).href).toBe(
      `${origin}${proxyBase}/data/m30.json?token=${token}`,
    );

    // 1b. fetch("data/m30.json") bare relative path -> resolved under the proxy base + ?token=
    void shimmedFetch("data/m30.json");
    expect(capturedFetchInputs[1]).toBe(`${origin}${proxyBase}/data/m30.json?token=${token}`);

    // 1c. fetch(new URL("/api/data.json", origin)) -> rewrites under proxyBase + ?token=
    void shimmedFetch(new URL("/api/data.json", origin));
    expect((capturedFetchInputs[2] as URL).href).toBe(
      `${origin}${proxyBase}/api/data.json?token=${token}`,
    );

    // 1d. Cross-origin URL is untouched
    const extUrl = new URL("https://external.example.com/data.json");
    void shimmedFetch(extUrl);
    expect(capturedFetchInputs[3]).toBe(extUrl);

    // 1e. Strings that only LOOK relative but resolve off-origin must never receive the token
    // (browsers strip leading whitespace/C0 controls and treat "\\" as "/" before resolving).
    const offOriginStrings = [
      " https://external.example.com/steal.json",
      "\thttps://external.example.com/steal.json",
      "\n//external.example.com/steal.json",
      "\u0001https://external.example.com/steal.json",
      "HTTPS://external.example.com/steal.json",
      "/\\external.example.com/steal.json",
      "\\\\external.example.com/steal.json",
      "  //external.example.com/steal.json",
    ];
    for (const raw of offOriginStrings) {
      // Sanity: the browser URL parser really does resolve these off-origin
      expect(new URL(raw, baseURI).origin).not.toBe(origin);
      const before = capturedFetchInputs.length;
      void shimmedFetch(raw);
      const sent = capturedFetchInputs[before];
      expect(sent).toBe(raw);
      expect(String(sent)).not.toContain(token);
    }

    // 1f. XMLHttpRequest goes through the same origin check
    const xhrOpened: unknown[] = [];
    function CaptureXHR() {}
    CaptureXHR.prototype.open = function open(_m: unknown, u: unknown) {
      xhrOpened.push(u);
    };
    vm.runInContext(
      scriptMatch![1]!,
      vm.createContext({
        window: { location: { origin }, fetch: () => Promise.resolve(null), XMLHttpRequest: CaptureXHR },
        document: { baseURI, visibilityState: "visible" },
        navigator: {},
        URL,
        Request,
        XMLHttpRequest: CaptureXHR,
        encodeURIComponent,
        setInterval,
        clearInterval,
      }),
    );
    const xhr = new (CaptureXHR as unknown as new () => { open: (m: string, u: string) => void })();
    xhr.open("GET", " https://external.example.com/x.json");
    xhr.open("GET", "api/ok.json");
    expect(xhrOpened[0]).toBe(" https://external.example.com/x.json");
    expect(xhrOpened[1]).toBe(`${origin}${proxyBase}/api/ok.json?token=${token}`);

    // 1g. Round 2: if page script changes <base href> to another origin, an absolute same-origin URL still
    // passes validation, and the shim must hand the browser the validated ABSOLUTE URL (never a root-relative
    // path that the browser would resolve against the attacker-controlled base).
    const evilBase = "https://evil.example.com/collect/";
    const evilFetches: unknown[] = [];
    const evilXhr: unknown[] = [];
    function EvilXHR() {}
    EvilXHR.prototype.open = function open(_m: unknown, u: unknown) {
      evilXhr.push(u);
    };
    const evilWindow: Record<string, unknown> = {
      location: { origin },
      fetch: (input: unknown) => {
        evilFetches.push(input);
        return Promise.resolve({ ok: true, status: 200, json: async () => ({}) });
      },
      XMLHttpRequest: EvilXHR,
    };
    vm.runInContext(
      scriptMatch![1]!,
      vm.createContext({
        window: evilWindow,
        document: { baseURI: evilBase, visibilityState: "visible" },
        navigator: {},
        URL,
        Request,
        XMLHttpRequest: EvilXHR,
        encodeURIComponent,
        setInterval,
        clearInterval,
      }),
    );
    const evilShimFetch = evilWindow.fetch as (input: unknown) => Promise<unknown>;
    void evilShimFetch(`${origin}/data/secret.json`);
    const sentStr = String(evilFetches[0]);
    expect(sentStr).toBe(`${origin}${proxyBase}/data/secret.json?token=${token}`);
    // Resolving the shim output against the evil base stays on the app origin
    expect(new URL(sentStr, evilBase).origin).toBe(origin);
    // Relative inputs resolve to evil origin -> untouched, token-free
    void evilShimFetch("data/x.json");
    expect(String(evilFetches[1])).toBe("data/x.json");
    expect(String(evilFetches[1])).not.toContain(token);
    const evilXhrInst = new (EvilXHR as unknown as new () => { open: (m: string, u: string) => void })();
    evilXhrInst.open("GET", `${origin}/api/ok.json`);
    expect(new URL(String(evilXhr[0]), evilBase).origin).toBe(origin);
    // Request objects are rebuilt with an absolute same-origin URL too
    void evilShimFetch(new Request(`${origin}/api/req.json`));
    const sentReq = evilFetches[2] as Request;
    expect(sentReq.url).toBe(`${origin}${proxyBase}/api/req.json?token=${token}`);
  });

  it("2a. buildEngineLoginCommand passes ANTIGRAVITY_APP_DATA_DIR for agy isolated login and gemini detects antigravity_state.pbtxt", () => {
    const tmpDir = makeTempDir("3pace-wave1-agy-");
    dirsToCleanup.push(tmpDir);

    const expectedAppDataDir = path.join(tmpDir, ".gemini", "antigravity");
    const agyCmd = buildEngineLoginCommand("antigravity", tmpDir, false);
    const agyAcpCmd = buildEngineLoginCommand("antigravity-acp", tmpDir, false);

    expect(agyCmd).toContain(`ANTIGRAVITY_APP_DATA_DIR='${expectedAppDataDir}'`);
    expect(agyAcpCmd).toContain(`ANTIGRAVITY_APP_DATA_DIR='${expectedAppDataDir}'`);

    // Gemini auth detection includes .gemini/antigravity/antigravity_state.pbtxt
    expect(detectProfileDirAuthenticated("gemini", tmpDir)).toBe(false);
    fs.mkdirSync(expectedAppDataDir, { recursive: true });
    fs.writeFileSync(path.join(expectedAppDataDir, "antigravity_state.pbtxt"), "oauth_token: \"abc\"\n", "utf8");
    expect(detectProfileDirAuthenticated("gemini", tmpDir)).toBe(true);
  });

  it("2b. invalidateLiveQuotaCache preserves last-known Claude snapshot (stale-while-revalidate) and PROVIDER_TIMEOUT_MS is 8000", () => {
    expect(PROVIDER_TIMEOUT_MS).toBe(8_000);

    const tmpDir = makeTempDir("3pace-wave1-quota-");
    dirsToCleanup.push(tmpDir);

    const claudeSnap: LiveProviderQuotaSnapshot = {
      fiveHourAvailable: true,
      fiveHourUsedPct: 22,
      fiveHourLeftPct: 78,
      fiveHourResetsAt: new Date(Date.now() + 3_600_000).toISOString(),
      sevenDayAvailable: true,
      weeklyUsedPct: 35,
      sevenDayLeftPct: 65,
      sevenDayResetsAt: new Date(Date.now() + 86_400_000).toISOString(),
      planLabel: "Claude Max",
      liveCheckedAt: new Date().toISOString(),
    };

    const defaultHome = os.homedir();
    setCachedLiveQuota("claude", defaultHome, claudeSnap);
    expect(getCachedLiveQuota("claude", defaultHome)?.fiveHourLeftPct).toBe(78);

    // Direct invalidate preserves snapshot
    invalidateLiveQuotaCache();
    expect(getCachedLiveQuota("claude", defaultHome)?.fiveHourLeftPct).toBe(78);

    // Account lifecycle operations (add, update, launch login) must NOT flicker/wipe Claude quota
    const added = addEngineAccount(tmpDir, {
      engine: "claude",
      label: "Claude Secondary",
      pending: true,
    });
    expect(getCachedLiveQuota("claude", defaultHome)?.fiveHourLeftPct).toBe(78);

    setCachedLiveQuota("claude", added.account.profileDir, {
      ...claudeSnap,
      fiveHourLeftPct: 91,
    });

    updateEngineAccount(tmpDir, added.account.id, { label: "Claude Secondary Renamed" });
    expect(getCachedLiveQuota("claude", defaultHome)?.fiveHourLeftPct).toBe(78);

    launchEngineAccountLogin(tmpDir, added.account.id);
    expect(getCachedLiveQuota("claude", defaultHome)?.fiveHourLeftPct).toBe(78);

    // Deleting the secondary account removes its cache entry but preserves default account's snapshot
    deleteEngineAccount(tmpDir, added.account.id);
    expect(getCachedLiveQuota("claude", added.account.profileDir)).toBeNull();
    expect(getCachedLiveQuota("claude", defaultHome)?.fiveHourLeftPct).toBe(78);
  });

  it("3. script-routines raises default timeoutMs to 180_000 and honors per-routine timeoutMs", async () => {
    expect(DEFAULT_SCRIPT_ROUTINE_TIMEOUT_MS).toBe(180_000);

    const tmpDir = makeTempDir("3pace-wave1-routine-");
    dirsToCleanup.push(tmpDir);
    const store = new ThreePaceStore(tmpDir);

    const created = createScriptRoutine(store, {
      name: "Short Timeout Check",
      command: "sleep 3",
      timeoutMs: 500,
    });
    expect(created.ok).toBe(true);
    expect(created.routine?.timeoutMs).toBe(500);

    const patched = patchScriptRoutine(store, created.routine!.id, { timeoutMs: 550 });
    expect(patched.ok).toBe(true);
    expect(patched.routine?.timeoutMs).toBe(550);

    const runRes = await runScriptRoutine(store, created.routine!.id);
    expect(runRes.ok).toBe(true);
    expect(runRes.exitCode).toBe(124);
    expect(runRes.outputSnippet).toContain("[timed out after 550ms]");
  });

  it("4. stream-exec captures expanded native tool names + toolUseId, and runner auto-creates taskLine & matches subagents by toolUseId", () => {
    const tmpDir = makeTempDir("3pace-wave1-sync-");
    dirsToCleanup.push(tmpDir);
    const store = new ThreePaceStore(tmpDir);
    const snap = store.getSnapshot();
    const bot = snap.bots[0]!;
    const threadId = bot.dmThreadId;

    // Ensure no running taskLine exists for this thread + bot
    snap.taskLines = [];

    // 4a. Claude Code Agent tool_use + tool_result parsing with toolUseId
    const claudeAgentUse = parseCliEvent(
      "claude",
      JSON.stringify({
        type: "assistant",
        message: {
          content: [
            {
              type: "tool_use",
              id: "toolu_agent_1",
              name: "Agent",
              input: { subagent_type: "Researcher", description: "Audit proxy shim" },
            },
            {
              type: "tool_use",
              id: "toolu_agent_2",
              name: "Agent",
              input: { subagent_type: "Researcher", description: "Audit quota cache" },
            },
          ],
        },
      }),
    );
    const agentEvents = claudeAgentUse.filter((e) => e.kind === "tool_event");
    expect(agentEvents).toHaveLength(2);
    expect(agentEvents[0]?.kind === "tool_event" ? agentEvents[0].tool.toolUseId : null).toBe("toolu_agent_1");
    expect(agentEvents[1]?.kind === "tool_event" ? agentEvents[1].tool.toolUseId : null).toBe("toolu_agent_2");

    const claudeToolResult = parseCliEvent(
      "claude",
      JSON.stringify({
        type: "user",
        message: {
          content: [
            {
              type: "tool_result",
              tool_use_id: "toolu_agent_1",
              content: "Done auditing proxy shim",
            },
          ],
        },
      }),
    );
    const resultEvent = claudeToolResult.find((e) => e.kind === "tool_event");
    expect(resultEvent?.kind === "tool_event" ? resultEvent.tool.toolUseId : null).toBe("toolu_agent_1");
    expect(resultEvent?.kind === "tool_event" ? resultEvent.tool.state : null).toBe("done");

    // Unrelated tool_result must NOT auto-create a taskLine
    const ignored = syncToolEventToTaskLineInDraft(snap, threadId, null, bot.id, {
      name: "tool_result",
      state: "done",
      toolUseId: "toolu_unrelated",
    });
    expect(ignored).toBe(false);
    expect(snap.taskLines).toHaveLength(0);

    // Syncing the two Agent tool_use events auto-creates a lightweight running taskLine
    expect(
      syncToolEventToTaskLineInDraft(
        snap,
        threadId,
        null,
        bot.id,
        (agentEvents[0] as { kind: "tool_event"; tool: Parameters<typeof syncToolEventToTaskLineInDraft>[4] }).tool,
      ),
    ).toBe(true);
    expect(
      syncToolEventToTaskLineInDraft(
        snap,
        threadId,
        null,
        bot.id,
        (agentEvents[1] as { kind: "tool_event"; tool: Parameters<typeof syncToolEventToTaskLineInDraft>[4] }).tool,
      ),
    ).toBe(true);

    expect(snap.taskLines).toHaveLength(1);
    const autoTl = snap.taskLines[0]!;
    expect(autoTl.status).toBe("running");
    expect(autoTl.leadBotId).toBe(bot.id);
    expect(autoTl.threadId).toBe(threadId);
    expect(autoTl.subagents).toHaveLength(2);
    expect(autoTl.steps).toHaveLength(2);

    // Finishing toolu_agent_1 marks ONLY toolu_agent_1 done; toolu_agent_2 stays running
    expect(
      syncToolEventToTaskLineInDraft(
        snap,
        threadId,
        null,
        bot.id,
        (resultEvent as { kind: "tool_event"; tool: Parameters<typeof syncToolEventToTaskLineInDraft>[4] }).tool,
      ),
    ).toBe(true);
    const sub1 = autoTl.subagents.find((s) => s.id.includes("toolu_agent_1"));
    const sub2 = autoTl.subagents.find((s) => s.id.includes("toolu_agent_2"));
    expect(sub1?.status).toBe("done");
    expect(sub2?.status).toBe("running");
    expect(autoTl.progressPct).toBe(50);

    // 4a'. A FAILED tool_result (is_error: true) must not count as completed work
    const claudeFailedResult = parseCliEvent(
      "claude",
      JSON.stringify({
        type: "user",
        message: {
          content: [
            {
              type: "tool_result",
              tool_use_id: "toolu_agent_2",
              is_error: true,
              content: "Agent crashed: permission denied",
            },
          ],
        },
      }),
    );
    const failedEvent = claudeFailedResult.find((e) => e.kind === "tool_event");
    expect(failedEvent?.kind === "tool_event" ? failedEvent.tool.state : null).toBe("error");
    expect(failedEvent?.kind === "tool_event" ? failedEvent.tool.toolUseId : null).toBe("toolu_agent_2");
    expect(
      syncToolEventToTaskLineInDraft(
        snap,
        threadId,
        null,
        bot.id,
        (failedEvent as { kind: "tool_event"; tool: Parameters<typeof syncToolEventToTaskLineInDraft>[4] }).tool,
      ),
    ).toBe(true);
    expect(sub2?.status).toBe("failed");
    expect(autoTl.steps.find((st) => st.id.includes("toolu_agent_2"))?.status).toBe("blocked");
    // Progress unchanged: only the genuinely successful toolu_agent_1 counts
    expect(autoTl.progressPct).toBe(50);

    // 4b. Verify Codex & AGY expanded tool names are parsed
    const codexTodo = parseCliEvent(
      "codex",
      JSON.stringify({
        type: "item.completed",
        item: {
          id: "item_todo_1",
          type: "todo_list",
          items: [
            { text: "Fix proxy", completed: true },
            { text: "Run vitest", completed: false },
          ],
        },
      }),
    );
    const codexTodoEvt = codexTodo.find((e) => e.kind === "tool_event");
    expect(codexTodoEvt?.kind === "tool_event" ? codexTodoEvt.tool.name : null).toBe("todo_list");
    expect(codexTodoEvt?.kind === "tool_event" ? codexTodoEvt.tool.toolUseId : null).toBe("item_todo_1");

    const codexSpawn = parseCliEvent(
      "codex",
      JSON.stringify({
        type: "item.started",
        item: {
          id: "call_spawn_1",
          type: "collab_tool_call",
          tool: "spawn_agent",
          arguments: { prompt: "Check build" },
        },
      }),
    );
    expect(codexSpawn.find((e) => e.kind === "tool_event")).toBeTruthy();

    const agyWorkflow = parseCliEvent(
      "antigravity-acp",
      JSON.stringify({
        event: "step_update",
        step_update: {
          step_id: "step_wf_1",
          step_type: "tool",
          state: "ACTIVE",
          tool_name: "run_workflow",
          tool_input: { Description: "Fan out code review" },
        },
      }),
    );
    const agyWfEvt = agyWorkflow.find((e) => e.kind === "tool_event");
    expect(agyWfEvt?.kind === "tool_event" ? agyWfEvt.tool.name : null).toBe("run_workflow");
    expect(agyWfEvt?.kind === "tool_event" ? agyWfEvt.tool.toolUseId : null).toBe("step_wf_1");

    const agySwarm = parseCliEvent(
      "antigravity-acp",
      JSON.stringify({
        event: "step_update",
        step_update: {
          step_id: "step_sw_1",
          step_type: "tool",
          state: "ACTIVE",
          tool_name: "swarm",
          tool_input: { name: "worker-1", brief: "Audit tests" },
        },
      }),
    );
    expect(agySwarm.find((e) => e.kind === "tool_event")).toBeTruthy();

    const claudeTaskCreate = parseCliEvent(
      "claude",
      JSON.stringify({
        type: "assistant",
        message: {
          content: [
            {
              type: "tool_use",
              id: "toolu_tc_1",
              name: "TaskCreate",
              input: { subject: "Verify wave 1", status: "in_progress" },
            },
          ],
        },
      }),
    );
    expect(claudeTaskCreate.find((e) => e.kind === "tool_event")).toBeTruthy();
  });
});
