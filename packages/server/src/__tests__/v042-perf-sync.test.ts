import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { gunzipSync } from "node:zlib";
import { afterEach, describe, expect, it } from "vitest";
import { buildSplitPromptContext } from "../ai/runner.ts";
import { ThreePaceStore } from "../db.ts";
import { P2pSyncCoordinator } from "../p2p/sync.ts";
import { dispatchLiveBrowserAction } from "../runtime/live-browser.ts";
import { startThreePaceServer } from "../index.ts";
import { TOOL_DESCRIPTORS, invokeRegisteredTool } from "../tool-registry.ts";

const LARGE_PNG_BASE64 = `data:image/png;base64,${Buffer.alloc(4096, 0x41).toString("base64")}`;

const cleanupFns: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  while (cleanupFns.length > 0) {
    const fn = cleanupFns.pop()!;
    await fn();
  }
});

async function startTempServer() {
  process.env.THREE_PACE_TEST_MODE = "1";
  process.env.THREE_PACE_DEMO_SEED = "1";
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "3pace-v042-perf-"));
  const srv = await startThreePaceServer({ dataDir: dir, port: 0, host: "127.0.0.1" });
  cleanupFns.push(async () => {
    await srv.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return { dir, srv };
}

function rawHttpRequest(
  baseUrl: string,
  reqPath: string,
  opts?: { method?: string; headers?: Record<string, string>; body?: string },
): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: Buffer }> {
  return new Promise((resolve, reject) => {
    const target = new URL(reqPath, baseUrl);
    const req = http.request(
      {
        hostname: target.hostname,
        port: target.port,
        path: target.pathname + target.search,
        method: opts?.method ?? "GET",
        headers: opts?.headers,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
        res.on("end", () => {
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks),
          });
        });
      },
    );
    req.on("error", reject);
    if (opts?.body) req.write(opts.body);
    req.end();
  });
}

describe("v0.42 Performance, Async Workflow, MiniApp Tools & Browser Click Focus", () => {
  it("1. Externalizes base64 avatars in threads[].readReceipts on load & incoming P2P read receipt", async () => {
    const { dir, srv } = await startTempServer();
    const threadId = srv.store.getSnapshot().threads[0]!.id;

    // Seed an inline base64 avatar inside readReceipts directly and persist
    srv.store.mutate("seed_inline_receipt_avatar", (snap) => {
      const t = snap.threads.find((x) => x.id === threadId)!;
      t.readReceipts = {
        usr_test: {
          userId: "usr_test",
          userName: "Alice",
          avatar: LARGE_PNG_BASE64,
          lastReadAt: Date.now(),
        },
      };
      (t.readReceipts.usr_test as unknown as { avatarUrl?: string }).avatarUrl = LARGE_PNG_BASE64;
    });

    // Reload store from disk — externalizeSnapshotAvatars must rewrite both avatar and avatarUrl
    const reloaded = new ThreePaceStore(dir);
    cleanupFns.push(() => reloaded.close());
    const reloadedThread = reloaded.getSnapshot().threads.find((x) => x.id === threadId)!;
    const rec = reloadedThread.readReceipts?.usr_test as { avatar?: string | null; avatarUrl?: string | null };
    expect(rec.avatar).toMatch(/^\/api\/attachments\//);
    expect(rec.avatarUrl).toMatch(/^\/api\/attachments\//);

    // Test P2P handleIncomingReadReceipt also externalizes inline base64 avatar
    const sync = new P2pSyncCoordinator(srv.store);
    const bobDmThreadId = "thr_dm_bob_receipt";
    srv.store.mutate("seed_friend_for_receipt", (snap) => {
      snap.threads.push({
        id: bobDmThreadId,
        kind: "friend_dm",
        targetId: "fr_receipt_1",
        title: "Bob",
        pinned: false,
        hidden: false,
        lastMessagePreview: "",
        unreadCount: 0,
        lastMessageAt: Date.now(),
      });
      snap.friends.push({
        id: "fr_receipt_1",
        name: "Bob",
        irohNodeId: "node_bob_receipt_test_001",
        status: "online",
        avatarUrl: LARGE_PNG_BASE64,
        dmThreadId: bobDmThreadId,
        addedAt: Date.now(),
        lastSeenAt: Date.now(),
      });
    });

    const receiptRes = sync.handleIncomingReadReceipt(
      {
        fromNodeId: "node_bob_receipt_test_001",
        threadId: bobDmThreadId,
        lastReadAt: Date.now() + 1000,
        avatarUrl: LARGE_PNG_BASE64,
      },
      "node_bob_receipt_test_001",
    );
    expect(receiptRes.ok).toBe(true);
    expect(receiptRes.receipt?.avatar).toMatch(/^\/api\/attachments\//);
  });

  it("2. /api/bootstrap?slim=1 trims bots prompt/memory, caps taskLines to 20, and gzips >4KB responses", async () => {
    const { srv } = await startTempServer();

    srv.store.mutate("seed_heavy_bots_and_tasklines", (snap) => {
      const bot = snap.bots[0]!;
      bot.systemPrompt = "S".repeat(5000);
      bot.memoryGeneral = "G".repeat(5000);
      bot.memoryOwnerPrivate = "P".repeat(5000);

      snap.taskLines = Array.from({ length: 30 }, (_, i) => ({
        id: `tl_${i}`,
        threadId: snap.threads[0]!.id,
        title: `Task Line #${i}`,
        status: "done" as const,
        leadBotId: bot.id,
        participants: [bot.id],
        steps: [],
        subagents: [],
        createdAt: 1000 + i,
        updatedAt: 2000 + i,
      }));
    });

    // Request with Accept-Encoding: gzip
    const gzipRes = await rawHttpRequest(srv.baseUrl, "/api/bootstrap?slim=1", {
      headers: { "Accept-Encoding": "gzip, deflate" },
    });
    expect(gzipRes.status).toBe(200);
    expect(gzipRes.headers["content-encoding"]).toBe("gzip");
    expect(String(gzipRes.headers.vary ?? "")).toContain("Accept-Encoding");
    expect(Number(gzipRes.headers["content-length"])).toBe(gzipRes.body.byteLength);

    const parsed = JSON.parse(gunzipSync(gzipRes.body).toString("utf8")) as {
      bots: Array<{ id: string; name: string; systemPrompt: string; memoryGeneral: string; memoryOwnerPrivate: string }>;
      taskLines: Array<{ id: string; updatedAt: number }>;
    };
    expect(parsed.bots[0]!.name).toBeTruthy();
    expect(parsed.bots[0]!.systemPrompt).toBe("");
    expect(parsed.bots[0]!.memoryGeneral).toBe("");
    expect(parsed.bots[0]!.memoryOwnerPrivate).toBe("");
    expect(parsed.taskLines).toHaveLength(20);
    // Most recent taskLine should be first (tl_29)
    expect(parsed.taskLines[0]!.id).toBe("tl_29");

    // Request without gzip header stays uncompressed
    const plainRes = await rawHttpRequest(srv.baseUrl, "/api/bootstrap?slim=1", {
      headers: { "Accept-Encoding": "identity" },
    });
    expect(plainRes.status).toBe(200);
    expect(plainRes.headers["content-encoding"]).toBeUndefined();
    const plainParsed = JSON.parse(plainRes.body.toString("utf8")) as { taskLines: unknown[] };
    expect(plainParsed.taskLines).toHaveLength(20);
  });

  it("3. POST /api/workflow-nets/:id/run appends recent 5 messages and supports async: true non-blocking runs", async () => {
    const { srv } = await startTempServer();
    const threadId = srv.store.getSnapshot().threads[0]!.id;

    // Seed 6 messages in thread
    srv.store.mutate("seed_thread_messages", (snap) => {
      snap.messagesByThread[threadId] = Array.from({ length: 6 }, (_, i) => ({
        id: `msg_wf_${i}`,
        threadId,
        senderId: "usr_me",
        senderName: "Sen",
        role: "user" as const,
        kind: "text" as const,
        text: `Discussion point #${i + 1}`,
        createdAt: Date.now() + i,
      }));
    });

    // Create a minimal workflow net
    const createRes = await rawHttpRequest(srv.baseUrl, "/api/workflow-nets", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Context & Async Test Net",
        kind: "ephemeral",
        threadId,
        nodes: [
          { id: "n_trig", type: "trigger", label: "Start", x: 0, y: 0 },
          { id: "n_agent", type: "agent", label: "Worker", prompt: "Summarize {{trigger}}", x: 200, y: 0 },
        ],
        edges: [{ id: "e1", from: "n_trig", to: "n_agent" }],
      }),
    });
    expect(createRes.status).toBe(200);
    const created = JSON.parse(createRes.body.toString("utf8")) as { net: { id: string } };
    const netId = created.net.id;

    // 3a) Synchronous run with short triggerInput appends latest 5 messages (points #2..#6, omitting #1)
    const syncRunRes = await rawHttpRequest(srv.baseUrl, `/api/workflow-nets/${netId}/run`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        threadId,
        triggerInput: "Go",
        dryRun: true,
      }),
    });
    expect(syncRunRes.status).toBe(200);
    const syncBody = JSON.parse(syncRunRes.body.toString("utf8")) as {
      ok: boolean;
      run: { status: string; outputs: Record<string, string> };
    };
    expect(syncBody.ok).toBe(true);
    expect(syncBody.run.status).toBe("completed");
    expect(syncBody.run.outputs.n_trig).toContain("Discussion point #6");
    expect(syncBody.run.outputs.n_trig).toContain("Discussion point #2");
    expect(syncBody.run.outputs.n_trig).not.toContain("Discussion point #1\n");

    // 3b) Async run returns immediately with async: true & status === "running", then finishes in background
    const asyncRunRes = await rawHttpRequest(srv.baseUrl, `/api/workflow-nets/${netId}/run`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        threadId,
        triggerInput: "Run async",
        async: true,
      }),
    });
    expect(asyncRunRes.status).toBe(200);
    const asyncBody = JSON.parse(asyncRunRes.body.toString("utf8")) as {
      ok: boolean;
      async: boolean;
      run: { id: string; status: string };
    };
    expect(asyncBody.ok).toBe(true);
    expect(asyncBody.async).toBe(true);
    expect(asyncBody.run.status).toBe("running");

    // Wait briefly for background DAG to complete
    await new Promise((r) => setTimeout(r, 150));
    const runsRes = await rawHttpRequest(srv.baseUrl, "/api/workflow-nets/runs");
    const runsBody = JSON.parse(runsRes.body.toString("utf8")) as {
      runs: Array<{ id: string; status: string }>;
    };
    const finished = runsBody.runs.find((r) => r.id === asyncBody.run.id);
    expect(finished?.status).toBe("completed");
  });

  it("4. Registers miniapp_read_page & miniapp_action, bridges /api/internal/collab/miniapp-dom, and injects screen priority prompt", async () => {
    const { srv } = await startTempServer();

    expect(TOOL_DESCRIPTORS.some((t) => t.name === "miniapp_read_page")).toBe(true);
    expect(TOOL_DESCRIPTORS.some((t) => t.name === "miniapp_action")).toBe(true);

    const group = srv.store.getSnapshot().groups[0]!;
    const bot = srv.store.getSnapshot().bots[0]!;

    // Seed a MiniApp and set it as active sharedScreen on the room
    srv.store.mutate("seed_miniapp_screen", (snap) => {
      snap.miniApps.push({
        id: "app_dash_test",
        name: "Ops Dashboard",
        description: "Test ops dashboard",
        kind: "html",
        url: "http://127.0.0.1:4100/ops",
        readDefaultAllow: true,
        writeRequiresConfirmCard: false,
        sessionSignedIn: true,
        htmlContent: "<html><body><h1>Live Metrics</h1><button id='refresh'>Refresh</button></body></html>",
        stateData: { activeUsers: 42 },
        updatedAt: Date.now(),
      });
      const g = snap.groups.find((x) => x.id === group.id)!;
      g.sharedScreen = {
        activeKind: "miniapp",
        miniAppId: "app_dash_test",
        updatedAt: Date.now(),
      };
    });

    // Verify tool-registry invocation resolves the room's active miniapp
    const regRead = invokeRegisteredTool(srv.store, {
      tool: "miniapp_read_page",
      botId: bot.id,
      threadId: group.threadId,
      args: {},
    });
    expect(regRead.ok).toBe(true);
    expect(regRead.data?.appId).toBe("app_dash_test");

    // Verify /api/internal/collab/miniapp-dom read_page returns state + fallbackText cleanly
    const domReadRes = await rawHttpRequest(srv.baseUrl, "/api/internal/collab/miniapp-dom", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "read_page", threadId: group.threadId, timeoutMs: 500 }),
    });
    expect(domReadRes.status).toBe(200);
    const domRead = JSON.parse(domReadRes.body.toString("utf8")) as {
      ok: boolean;
      appId: string;
      name: string;
      stateData: { activeUsers: number };
      fallbackText: string;
    };
    expect(domRead.ok).toBe(true);
    expect(domRead.appId).toBe("app_dash_test");
    expect(domRead.name).toBe("Ops Dashboard");
    expect(domRead.stateData.activeUsers).toBe(42);
    expect(domRead.fallbackText).toContain("Live Metrics");

    // Verify prompt injection includes active MiniApp details & strict screen/miniapp tool priority
    const split = buildSplitPromptContext(
      srv.store.getSnapshot(),
      group.threadId,
      bot,
      true,
      null,
      srv.store,
    );
    expect(split.systemPrompt).toContain("【屏幕与小程序操控优先级】");
    expect(split.systemPrompt).toContain("miniapp_read_page / miniapp_action");
    expect(split.dynamicContext).toContain("当前房间屏幕状态");
    expect(split.dynamicContext).toContain("Ops Dashboard");
    expect(split.dynamicContext).toContain("app_dash_test");
  });

  it("5. dispatchLiveBrowserAction forwards button & returns focusedEditable from Electron bridge on click", async () => {
    const receivedPayloads: Array<Record<string, unknown>> = [];
    const mockBridge = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", () => {
        receivedPayloads.push(JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>);
        res.statusCode = 200;
        res.setHeader("Content-Type", "application/json");
        res.end(
          JSON.stringify({
            ok: true,
            running: true,
            url: "https://example.com",
            title: "Example",
            tabs: [],
            roomId: "room_click_test",
            focusedEditable: true,
          }),
        );
      });
    });

    await new Promise<void>((resolve) => mockBridge.listen(0, "127.0.0.1", resolve));
    const addr = mockBridge.address() as { port: number };
    const prevUrl = process.env.THREE_PACE_ELECTRON_BRIDGE_URL;
    const prevToken = process.env.THREE_PACE_ELECTRON_BRIDGE_TOKEN;
    process.env.THREE_PACE_ELECTRON_BRIDGE_URL = `http://127.0.0.1:${addr.port}`;
    process.env.THREE_PACE_ELECTRON_BRIDGE_TOKEN = "test-bridge-token";

    cleanupFns.push(async () => {
      if (prevUrl === undefined) delete process.env.THREE_PACE_ELECTRON_BRIDGE_URL;
      else process.env.THREE_PACE_ELECTRON_BRIDGE_URL = prevUrl;
      if (prevToken === undefined) delete process.env.THREE_PACE_ELECTRON_BRIDGE_TOKEN;
      else process.env.THREE_PACE_ELECTRON_BRIDGE_TOKEN = prevToken;
      await new Promise<void>((resolve) => mockBridge.close(() => resolve()));
    });

    const out = await dispatchLiveBrowserAction({
      action: "click",
      x: 120,
      y: 240,
      button: "right",
      roomId: "room_click_test",
    });

    expect(out.ok).toBe(true);
    expect(out.focusedEditable).toBe(true);
    expect(receivedPayloads[0]?.action).toBe("click");
    expect(receivedPayloads[0]?.button).toBe("right");
  });
});
