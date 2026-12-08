import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { afterEach, describe, expect, it } from "vitest";
import { ThreePaceStore } from "../db.ts";
import { P2pSyncCoordinator, getP2pSyncCoordinator, resolveRemoteDebugPolicy } from "../p2p/sync.ts";
import { createRequestHandler } from "../routes.ts";
import { saveAssistantHeartbeatConfig } from "../runtime/assistant-heartbeat.ts";
import {
  notifyPairedMobiles,
  registerMobilePushDevice,
  shouldSkipMutedGroupNotification,
} from "../runtime/push-notify.ts";
import { RemoteAccessManager } from "../runtime/remote-access.ts";

const tempDirs: string[] = [];
const openServers: http.Server[] = [];

function makeTempDir(prefix = "3pace-v060-test-"): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

async function startTestServer(store: ThreePaceStore): Promise<{
  port: number;
  baseUrl: string;
  remoteAccess: RemoteAccessManager;
  sync: P2pSyncCoordinator;
}> {
  let port = 0;
  const remoteAccess = new RemoteAccessManager(store.dataDir, () => port, { autoStart: false });
  const handler = createRequestHandler(store, () => port, undefined, remoteAccess);
  const server = http.createServer((req, res) => {
    void handler(req, res);
  });
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const addr = server.address();
  port = typeof addr === "object" && addr ? addr.port : 0;
  openServers.push(server);
  return {
    port,
    baseUrl: `http://127.0.0.1:${port}`,
    remoteAccess,
    sync: getP2pSyncCoordinator(store),
  };
}

afterEach(async () => {
  while (openServers.length > 0) {
    const srv = openServers.pop()!;
    await new Promise<void>((resolve) => srv.close(() => resolve()));
  }
  while (tempDirs.length > 0) {
    const d = tempDirs.pop()!;
    try {
      fs.rmSync(d, { recursive: true, force: true });
    } catch {
      // ignore cleanup error
    }
  }
});

describe("v0.6.0 wave — push notifications", () => {
  it("deduplicates by messageId, never coalesces @mention, keeps live messages out of quiet hours, and skips muted groups", async () => {
    const dir = makeTempDir("3pace-push-v060-");
    registerMobilePushDevice(
      {
        deviceId: "ios-test-1",
        pushToken: "tok-test-1",
        gatewayUrl: "http://127.0.0.1:19999",
      },
      dir,
    );
    // Configure quiet hours to cover all 24h so isWithinQuietHours() is guaranteed true
    saveAssistantHeartbeatConfig(dir, {
      enabled: true,
      quietHoursStart: "00:00",
      quietHoursEnd: "23:59",
    });

    let pushCount = 0;
    const mockFetch: typeof fetch = async () => {
      pushCount += 1;
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    };

    // 1. Quiet hours suppresses background "inbox"
    const inboxRes = await notifyPairedMobiles({ kind: "inbox", title: "巡检" }, { baseDir: dir, fetchImpl: mockFetch });
    expect(inboxRes.skipped).toBe(true);
    expect(inboxRes.skippedReason).toBe("quiet_hours");
    expect(pushCount).toBe(0);

    // 2. Quiet hours does NOT swallow live chat "message"
    const msg1 = await notifyPairedMobiles(
      { kind: "message", threadId: "t_push_1", messageId: "msg_dedupe_001", title: "Alice", body: "Hello" },
      { baseDir: dir, fetchImpl: mockFetch },
    );
    expect(msg1.delivered).toBe(1);
    expect(pushCount).toBe(1);

    // 3. Same messageId is NEVER pushed twice
    const dupRes = await notifyPairedMobiles(
      { kind: "message", threadId: "t_push_other", messageId: "msg_dedupe_001", title: "Alice", body: "Hello" },
      { baseDir: dir, fetchImpl: mockFetch },
    );
    expect(dupRes.skipped).toBe(true);
    expect(dupRes.skippedReason).toBe("duplicate_message");
    expect(pushCount).toBe(1);

    // 4. Rapid second "message" in the same thread IS coalesced within 3s
    const coalescedRes = await notifyPairedMobiles(
      { kind: "message", threadId: "t_push_1", messageId: "msg_dedupe_002", title: "Alice", body: "Second msg" },
      { baseDir: dir, fetchImpl: mockFetch },
    );
    expect(coalescedRes.skipped).toBe(true);
    expect(coalescedRes.skippedReason).toBe("coalesced");
    expect(pushCount).toBe(1);

    // 5. @mention in the same thread is NEVER coalesced
    const mentionRes = await notifyPairedMobiles(
      { kind: "mention", threadId: "t_push_1", messageId: "msg_dedupe_003", title: "Alice", body: "@Jasper check this" },
      { baseDir: dir, fetchImpl: mockFetch },
    );
    expect(mentionRes.delivered).toBe(1);
    expect(pushCount).toBe(2);

    // 6. Muted group skips regular message but allows @mention
    const mutedSnap = {
      me: { name: "Jasper" },
      groups: [{ threadId: "grp_muted_1", muted: true }],
    };
    expect(shouldSkipMutedGroupNotification(mutedSnap, "grp_muted_1", "普通群消息", "message")).toBe(true);
    expect(shouldSkipMutedGroupNotification(mutedSnap, "grp_muted_1", "@Jasper 看一下", "mention")).toBe(false);
  });
});

describe("v0.6.0 wave — 5-level remoteDebugPolicies & anti-self-approval lock", () => {
  it("enforces off / readonly / write_approve / rw_approve / full and permanent rule bypass", async () => {
    const dir = makeTempDir("3pace-rdbg-5level-");
    const store = new ThreePaceStore(dir);
    const sync = new P2pSyncCoordinator(store);
    const friendId = "friend_carol";
    const friendNodeId = "iroh://friend-node-carol-5level";

    store.mutate("seed_carol_and_bot", (snap) => {
      snap.friends.push({
        id: friendId,
        name: "Carol",
        irohNodeId: friendNodeId,
        status: "online",
        dmThreadId: "dm_friend_carol",
        addedAt: Date.now(),
      });
      snap.threads.push({
        id: "dm_friend_carol",
        kind: "friend_dm",
        targetId: friendId,
        title: "Carol",
        pinned: false,
        hidden: false,
        unreadCount: 0,
        lastMessagePreview: "",
        lastMessageAt: Date.now(),
      });
      snap.bots.push({
        id: "bot_rdbg_5",
        name: "DebugBot",
        title: "Engineer",
        ownerId: snap.me.id,
        ownerName: snap.me.name,
        ownerDeviceName: snap.me.deviceName,
        engine: "codex",
        model: "gpt-5",
        systemPrompt: "",
        dmThreadId: "dm_bot_rdbg_5",
        busy: false,
        turnPhase: "idle",
      } as (typeof snap.bots)[number]);
      snap.me.remoteDebugAllowedFriendIds = [];
      snap.me.remoteDebugPolicies = { [friendId]: "off" };
    });

    const setPolicy = (policy: "off" | "readonly" | "write_approve" | "rw_approve" | "full") => {
      store.mutate("set_policy", (snap) => {
        snap.me.remoteDebugPolicies = { ...(snap.me.remoteDebugPolicies ?? {}), [friendId]: policy };
        snap.me.remoteDebugPermanentRules = [];
      });
    };

    // 1. off -> 403 for read & write
    expect(resolveRemoteDebugPolicy(store.getSnapshot(), friendId)).toBe("off");
    expect(sync.handleIncomingRemoteDebugRuntime({ botId: "bot_rdbg_5" }, friendNodeId).status).toBe(403);
    expect((await sync.handleIncomingRemoteDebugExec({ command: "echo hi" }, friendNodeId)).status).toBe(403);

    // 2. readonly -> 200 for read, 403 for write
    setPolicy("readonly");
    expect(sync.handleIncomingRemoteDebugRuntime({ botId: "bot_rdbg_5" }, friendNodeId).status).toBe(200);
    expect(sync.handleIncomingRemoteDebugProcesses({}, friendNodeId).status).toBe(200);
    expect(sync.handleIncomingRemoteDebugServerLogs({}, friendNodeId).status).toBe(200);
    const roExec = await sync.handleIncomingRemoteDebugExec({ command: "echo hi" }, friendNodeId);
    expect(roExec.status).toBe(403);
    expect(roExec.code).toBe("REMOTE_DEBUG_READONLY");

    // 3. write_approve -> 200 for read, 202 pendingApproval for write, 200 after permanent rule
    setPolicy("write_approve");
    expect(sync.handleIncomingRemoteDebugRuntime({ botId: "bot_rdbg_5" }, friendNodeId).status).toBe(200);
    const waExec = await sync.handleIncomingRemoteDebugExec({ command: "echo approved_test" }, friendNodeId);
    expect(waExec.status).toBe(202);
    expect(waExec.pendingApproval).toBe(true);
    expect(waExec.cardId).toBeTruthy();

    store.mutate("add_perm_rule_exec", (snap) => {
      snap.me.remoteDebugPermanentRules = [
        { id: "rule_1", friendId, scope: "exec", createdAt: Date.now() },
      ];
    });
    const waExecAfterRule = await sync.handleIncomingRemoteDebugExec({ command: "echo approved_test" }, friendNodeId);
    expect(waExecAfterRule.status).toBe(200);
    expect(waExecAfterRule.ok).toBe(true);
    expect(waExecAfterRule.stdout).toContain("approved_test");

    // 4. rw_approve -> 202 for BOTH read and write until permanent rule added
    setPolicy("rw_approve");
    const rwRead = sync.handleIncomingRemoteDebugServerLogs({}, friendNodeId);
    expect(rwRead.status).toBe(202);
    expect(rwRead.pendingApproval).toBe(true);
    const rwReset = sync.handleIncomingRemoteDebugBotReset({ botId: "bot_rdbg_5" }, friendNodeId);
    expect(rwReset.status).toBe(202);
    expect(rwReset.pendingApproval).toBe(true);

    store.mutate("add_perm_rule_all", (snap) => {
      snap.me.remoteDebugPermanentRules = [
        { id: "rule_all", friendId, scope: "all", createdAt: Date.now() },
      ];
    });
    expect(sync.handleIncomingRemoteDebugServerLogs({}, friendNodeId).status).toBe(200);
    expect(sync.handleIncomingRemoteDebugBotReset({ botId: "bot_rdbg_5" }, friendNodeId).status).toBe(200);

    // 5. full -> 200 immediately for read & write
    setPolicy("full");
    const fullExec = await sync.handleIncomingRemoteDebugExec({ command: "echo token=secret123" }, friendNodeId);
    expect(fullExec.status).toBe(200);
    expect(fullExec.stdout).toContain("token=[REDACTED]");
    expect(fullExec.stdout).not.toContain("secret123");
  });

  it("blocks Desktop self-approval with REMOTE_CONTROL_ACTIVE_APPROVAL_LOCKED while remote control is active, and allows paired Mobile", async () => {
    const dir = makeTempDir("3pace-rdbg-lock-");
    const store = new ThreePaceStore(dir);
    const { baseUrl, remoteAccess, sync } = await startTestServer(store);
    const friendId = "friend_dave";
    const friendNodeId = "iroh://friend-node-dave-rc";

    store.mutate("seed_dave", (snap) => {
      snap.friends.push({
        id: friendId,
        name: "Dave",
        irohNodeId: friendNodeId,
        status: "online",
        dmThreadId: "dm_friend_dave",
        remoteControlPolicy: "direct",
        addedAt: Date.now(),
      });
      snap.threads.push({
        id: "dm_friend_dave",
        kind: "friend_dm",
        targetId: friendId,
        title: "Dave",
        pinned: false,
        hidden: false,
        unreadCount: 0,
        lastMessagePreview: "",
        lastMessageAt: Date.now(),
      });
      snap.me.remoteDebugPolicies = { [friendId]: "write_approve" };
    });

    // Activate an incoming remote screen control session
    const rcReq = sync.handleIncomingRemoteControlRequest({ fromNodeId: friendNodeId }, friendNodeId);
    expect(rcReq.status).toBe("active");

    // Trigger a pending remote_debug_approval card
    const pendingRes = await sync.handleIncomingRemoteDebugExec({ command: "echo hi" }, friendNodeId);
    expect(pendingRes.status).toBe(202);
    const cardId = pendingRes.cardId!;
    expect(cardId).toBeTruthy();

    // 1. Desktop (direct loopback, no paired mobile bearer token) -> 403 REMOTE_CONTROL_ACTIVE_APPROVAL_LOCKED
    const desktopResp = await fetch(`${baseUrl}/api/action-cards/${encodeURIComponent(cardId)}/resolve`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ resolution: "approved_always" }),
    });
    expect(desktopResp.status).toBe(403);
    const desktopJson = (await desktopResp.json()) as { code?: string };
    expect(desktopJson.code).toBe("REMOTE_CONTROL_ACTIVE_APPROVAL_LOCKED");

    // 2. Paired Mobile (valid Bearer pairToken) -> 200 and saves permanent rule on approved_always
    const pairToken = remoteAccess.getConfig().pairToken;
    const mobileResp = await fetch(`${baseUrl}/api/action-cards/${encodeURIComponent(cardId)}/resolve`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${pairToken}`,
      },
      body: JSON.stringify({ resolution: "approved_always" }),
    });
    expect(mobileResp.status).toBe(200);
    const rules = store.getSnapshot().me.remoteDebugPermanentRules ?? [];
    expect(rules.some((r) => r.friendId === friendId && r.scope === "exec")).toBe(true);
  });
});

describe("v0.6.0 wave — workflow-progress & bootstrap slim+gzip", () => {
  it("POST /api/internal/workflow-progress drives start -> step -> gate -> finish on liveTaskCard", async () => {
    const dir = makeTempDir("3pace-wf-prog-");
    const store = new ThreePaceStore(dir);
    const { baseUrl } = await startTestServer(store);
    const threadId = "t_wf_prog_1";

    store.mutate("seed_thread", (snap) => {
      snap.threads.push({
        id: threadId,
        kind: "group",
        targetId: "grp_wf_1",
        title: "Workflow Room",
        pinned: false,
        hidden: false,
        unreadCount: 0,
        lastMessagePreview: "",
        lastMessageAt: Date.now(),
      });
    });

    // 1. start
    const startRes = await fetch(`${baseUrl}/api/internal/workflow-progress`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        op: "start",
        threadId,
        title: "每日财务对账脚本",
        steps: [
          { id: "s1", title: "拉取账单", status: "running" },
          { id: "s2", title: "核对差异", status: "pending" },
        ],
      }),
    });
    expect(startRes.status).toBe(200);
    const startData = (await startRes.json()) as { ok: boolean; taskLineId: string; messageId: string };
    expect(startData.ok).toBe(true);
    expect(startData.taskLineId).toBeTruthy();
    expect(startData.messageId).toBeTruthy();

    // 2. step
    const stepRes = await fetch(`${baseUrl}/api/internal/workflow-progress`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        op: "step",
        threadId,
        taskLineId: startData.taskLineId,
        stepId: "s1",
        status: "done",
        detail: "已拉取 120 笔记录",
      }),
    });
    expect(stepRes.status).toBe(200);

    // 3. gate
    const gateRes = await fetch(`${baseUrl}/api/internal/workflow-progress`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        op: "gate",
        threadId,
        taskLineId: startData.taskLineId,
        summary: "发现 2 笔差异，待人工确认",
      }),
    });
    expect(gateRes.status).toBe(200);
    const msgAtGate = store.getSnapshot().messagesByThread[threadId]?.find((m) => m.id === startData.messageId);
    expect(msgAtGate?.liveTaskCard?.phase).toBe("awaiting_approval");
    expect(msgAtGate?.liveTaskCard?.approvalRequired).toBe(true);

    // 4. finish
    const finishRes = await fetch(`${baseUrl}/api/internal/workflow-progress`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        op: "finish",
        threadId,
        taskLineId: startData.taskLineId,
        status: "completed",
        summary: "对账完成，报告已生成",
        docRefs: [{ id: "doc_1", title: "对账报告" }],
      }),
    });
    expect(finishRes.status).toBe(200);
    const msgAtFinish = store.getSnapshot().messagesByThread[threadId]?.find((m) => m.id === startData.messageId);
    expect(msgAtFinish?.liveTaskCard?.phase).toBe("completed");
    expect(msgAtFinish?.liveTaskCard?.steps?.find((s) => s.id === "s1")?.status).toBe("done");
    expect(msgAtFinish?.text).toContain("对账完成");
  });

  it("GET /api/bootstrap?slim=1 strips heavy doc bodies and gzips response when Accept-Encoding: gzip", async () => {
    const dir = makeTempDir("3pace-bootstrap-slim-");
    const store = new ThreePaceStore(dir);
    store.mutate("seed_heavy_doc", (snap) => {
      snap.docs.push({
        id: "doc_heavy_1",
        title: "大文档",
        kind: "sheet",
        ownerId: snap.me.id,
        ownerName: snap.me.name,
        visibility: "private",
        grants: [],
        content: "X".repeat(20_000),
        sheets: [{ id: "sh1", title: "Sheet1", frozenRows: 1, frozenCols: 0, colWidths: {}, rows: [[{ raw: "val" }]] }],
        boardNodes: [{ id: "bn1", kind: "note", label: "node", x: 0, y: 0, w: 120, h: 80 }],
        slides: [{ id: "sl1", title: "Slide 1", bullets: ["a"] }],
        createdBy: "person",
        updatedAt: Date.now(),
        createdAt: Date.now(),
      });
    });
    const { port } = await startTestServer(store);

    const rawRes = await new Promise<{ status: number; headers: http.IncomingHttpHeaders; body: Buffer }>((resolve, reject) => {
      const req = http.get(
        {
          hostname: "127.0.0.1",
          port,
          path: "/api/bootstrap?slim=1",
          headers: { "Accept-Encoding": "gzip" },
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on("data", (c: Buffer) => chunks.push(c));
          res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) }));
        },
      );
      req.on("error", reject);
    });

    expect(rawRes.status).toBe(200);
    expect(rawRes.headers["content-encoding"]).toBe("gzip");
    expect(String(rawRes.headers.vary ?? "")).toContain("Accept-Encoding");
    const parsed = JSON.parse(zlib.gunzipSync(rawRes.body).toString("utf8")) as {
      docs: Array<Record<string, unknown>>;
    };
    const heavyDoc = parsed.docs.find((d) => d.id === "doc_heavy_1")!;
    expect(heavyDoc).toBeTruthy();
    expect(heavyDoc.title).toBe("大文档");
    expect(heavyDoc.content).toBe("");
    expect(heavyDoc.sheets).toBeUndefined();
    expect(heavyDoc.boardNodes).toBeUndefined();
    expect(heavyDoc.slides).toBeUndefined();
  });
});
