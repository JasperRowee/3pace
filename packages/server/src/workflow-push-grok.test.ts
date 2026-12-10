import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Bot, Group } from "@3pace/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ENGINE_META, inferPlanMonthlyCostUsd } from "./ai/engines.ts";
import { listModelLabRuns } from "./ai/model-lab-arena.ts";
import { buildCliEngineArgs } from "./ai/stream-exec.ts";
import { pickRespondingBot } from "./chat-engine.ts";
import { type RunningThreePaceServer, startThreePaceServer } from "./index.ts";
import {
  adoptBlindContender,
  approveLiveTaskCard,
  spawnWorkers,
} from "./runtime/assignments.ts";
import {
  generateApnsJwt,
  registerMobilePushDevice,
} from "./runtime/push-notify.ts";

function makeBot(id: string, name: string, overrides?: Partial<Bot>): Bot {
  const now = Date.now();
  return {
    id,
    name,
    title: `${name} 专员`,
    ownerId: "user_me",
    ownerName: "Sen",
    ownerDeviceName: "Mac",
    engine: "claude",
    model: "claude-sonnet-5",
    memoryGeneral: "",
    memoryOwnerPrivate: "",
    systemPrompt: `You are ${name}.`,
    callPolicy: {
      allowedCallers: ["*"],
      allowChatAndRead: true,
      allowDocAndSheetWrite: true,
      allowShellExecution: true,
      allowMiniAppWrite: true,
      allowBrowserControl: false,
      exposeOwnerPrivateMemoryInGroups: false,
    },
    skillIds: [],
    busy: false,
    currentActivity: null,
    dmThreadId: `thread_dm_${id}`,
    createdAt: now,
    ...overrides,
  };
}

describe("APNs Direct Push, Grok CLI Detection, Auto-Route Busy Guard, NeedsYou Sync, Blind Reference & Per-Task Stop", () => {
  let tmpDir: string;
  let srv: RunningThreePaceServer;

  beforeEach(async () => {
    process.env.THREE_PACE_TEST_MODE = "1";
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "3pace-wf-push-grok-"));
    srv = await startThreePaceServer({ port: 0, dataDir: tmpDir });
  });

  afterEach(async () => {
    await srv.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  async function api<T>(urlPath: string, init?: RequestInit): Promise<{ status: number; body: T }> {
    const res = await fetch(`http://127.0.0.1:${srv.port}${urlPath}`, {
      ...init,
      headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) },
    });
    return { status: res.status, body: (await res.json()) as T };
  }

  it("supports direct APNs config API without leaking key bytes, direct://apns registration, and ES256 JWT generation", async () => {
    const initial = await api<{
      ok: boolean;
      configured: boolean;
      keyId: string | null;
      teamId: string | null;
      bundleId: string | null;
      keyExists: boolean;
    }>("/api/mobile/push/apns-config");
    expect(initial.status).toBe(200);
    expect(initial.body.ok).toBe(true);
    expect(initial.body.configured).toBe(false);
    expect(initial.body.keyExists).toBe(false);

    // Generate a real P-256 EC keypair in PEM format to test ES256 signing
    const { privateKey } = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
    const pem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();

    const saved = await api<{
      ok: boolean;
      configured: boolean;
      keyId: string;
      teamId: string;
      bundleId: string;
      keyExists: boolean;
      keyPem?: unknown;
    }>("/api/mobile/push/apns-config", {
      method: "POST",
      body: JSON.stringify({
        keyId: "TESTKEY123",
        teamId: "TEAM123456",
        bundleId: "io.3pace.mobile",
        keyPem: pem,
      }),
    });
    expect(saved.status).toBe(200);
    expect(saved.body.ok).toBe(true);
    expect(saved.body.configured).toBe(true);
    expect(saved.body.keyId).toBe("TESTKEY123");
    expect(saved.body.teamId).toBe("TEAM123456");
    expect(saved.body.bundleId).toBe("io.3pace.mobile");
    expect(saved.body.keyExists).toBe(true);
    expect(saved.body.keyPem).toBeUndefined();
    expect(JSON.stringify(saved.body)).not.toContain("PRIVATE KEY");

    // Empty gatewayUrl defaults to direct://apns when direct APNs config exists
    const regEmpty = registerMobilePushDevice(
      {
        deviceId: "ios-direct-1",
        pushToken: "deadbeef1234567890",
        gatewayUrl: "",
        platform: "ios",
      },
      tmpDir,
    );
    expect(regEmpty.gatewayUrl).toBe("direct://apns");

    // Explicit direct://apns also accepted
    const regDirect = registerMobilePushDevice(
      {
        deviceId: "ios-direct-2",
        pushToken: "cafebabe9876543210",
        gatewayUrl: "direct://apns",
        platform: "ios",
      },
      tmpDir,
    );
    expect(regDirect.gatewayUrl).toBe("direct://apns");

    // ES256 JWT generation & 45-min caching
    const keyPath = path.join(tmpDir, "apns", "AuthKey_TESTKEY123.p8");
    const cfg = { keyId: "TESTKEY123", teamId: "TEAM123456", bundleId: "io.3pace.mobile", keyPath };
    const jwt1 = generateApnsJwt(cfg, 1_700_000_000_000);
    const jwt2 = generateApnsJwt(cfg, 1_700_000_060_000);
    expect(jwt1.split(".")).toHaveLength(3);
    expect(jwt2).toBe(jwt1); // cached within 45 min
    const header = JSON.parse(Buffer.from(jwt1.split(".")[0]!, "base64url").toString("utf8")) as {
      alg: string;
      kid: string;
    };
    expect(header.alg).toBe("ES256");
    expect(header.kid).toBe("TESTKEY123");
  });

  it("configures Grok Build CLI metadata, args, and plan monthly cost inference", () => {
    const grokMeta = ENGINE_META.find((m) => m.engine === "grok");
    expect(grokMeta).toBeDefined();
    expect(grokMeta?.cliBinaries).toEqual(["grok", "grok-build", "grok-cli"]);

    expect(inferPlanMonthlyCostUsd("grok", "SuperGrok")).toBe(30);
    expect(inferPlanMonthlyCostUsd("grok", "SuperGrok Heavy")).toBe(300);
    expect(inferPlanMonthlyCostUsd("grok", "Grok Pro")).toBe(30);

    const args = buildCliEngineArgs("grok", "hello grok", { model: "grok-4-7" });
    expect(args).toEqual(["-p", "hello grok", "--output-format", "streaming-json", "--always-approve", "--model", "grok-4-7"]);
  });

  it("skips bots waiting on approval or pending blind pick during auto-route and falls back only when all are occupied", () => {
    const botJuno = makeBot("bot_juno", "Juno");
    const botNova = makeBot("bot_nova", "Nova");
    const groupThreadId = "thread_grp_route";

    srv.store.mutate("setup_route_group", (snap) => {
      snap.bots.push(botJuno, botNova);
      snap.threads.push({
        id: groupThreadId,
        kind: "group",
        targetId: "grp_route",
        title: "测试协作群",
        lastMessagePreview: "",
        lastMessageAt: Date.now(),
        unreadCount: 0,
        pinned: false,
        hidden: false,
      });
      const grp: Group = {
        id: "grp_route",
        name: "测试协作群",
        threadId: groupThreadId,
        memberBotIds: [botJuno.id, botNova.id],
        memberFriendIds: [],
        defaultResponder: { kind: "auto" },
        recipientRouting: "auto",
        createdAt: Date.now(),
      };
      snap.groups.push(grp);
      // Juno has a completed blind pick awaiting user winner adoption (winnerWorkerId = null)
      snap.taskLines.unshift({
        id: "tl_juno_blind",
        threadId: groupThreadId,
        title: "Juno 盲评待选",
        status: "done",
        leadBotId: botJuno.id,
        steps: [],
        subagents: [],
        progressPct: 100,
        createdAt: Date.now(),
        updatedAt: Date.now(),
        completedAt: Date.now(),
        liveTaskCard: {
          taskLineId: "tl_juno_blind",
          mode: "blind",
          specEnabled: false,
          approvalRequired: false,
          phase: "completed",
          leadBotId: botJuno.id,
          title: "Juno 盲评待选",
          startedAt: Date.now(),
          updatedAt: Date.now(),
          blindResult: {
            labRunId: null,
            savedAsReference: false,
            winnerWorkerId: null,
            rankings: [
              { workerId: "w1", role: "候选 A", model: "claude-sonnet-5", output: "方案 A" },
              { workerId: "w2", role: "候选 B", model: "gpt-6.2-sol", output: "方案 B" },
            ],
          },
        },
      });
    });

    // Auto-route must skip Juno (pending blind pick) and pick Nova
    const picked1 = pickRespondingBot(srv.store.getSnapshot(), groupThreadId, "帮我并行排查另一个问题");
    expect(picked1?.id).toBe(botNova.id);

    // Now give Nova an awaiting_approval taskLine too -> every bot is occupied -> falls back cleanly
    srv.store.mutate("nova_awaiting_approval", (snap) => {
      snap.taskLines.unshift({
        id: "tl_nova_approval",
        threadId: groupThreadId,
        title: "Nova 待审批",
        status: "waiting_user",
        leadBotId: botNova.id,
        steps: [],
        subagents: [],
        progressPct: 0,
        createdAt: Date.now(),
        updatedAt: Date.now(),
        completedAt: null,
        liveTaskCard: {
          taskLineId: "tl_nova_approval",
          mode: "parallel",
          specEnabled: false,
          approvalRequired: true,
          phase: "awaiting_approval",
          leadBotId: botNova.id,
          title: "Nova 待审批",
          startedAt: Date.now(),
          updatedAt: Date.now(),
        },
      });
    });

    const pickedFallback = pickRespondingBot(srv.store.getSnapshot(), groupThreadId, "第三个任务");
    expect(pickedFallback).not.toBeNull();
    expect([botJuno.id, botNova.id]).toContain(pickedFallback!.id);
  });

  it("syncs awaiting_approval & blind_pick to NeedsYou, decouples blind pick from Model Lab until save-blind-reference, and supports per-task stop", async () => {
    const botA = makeBot("bot_lead_a", "LeadA");
    const botB = makeBot("bot_lead_b", "LeadB");
    const threadId = "thread_wf_sync";

    srv.store.mutate("setup_wf_sync", (snap) => {
      snap.bots.push(botA, botB);
      snap.threads.push({
        id: threadId,
        kind: "group",
        targetId: "grp_wf_sync",
        title: "工作流同步群",
        lastMessagePreview: "",
        lastMessageAt: Date.now(),
        unreadCount: 0,
        pinned: false,
        hidden: false,
      });
      snap.groups.push({
        id: "grp_wf_sync",
        name: "工作流同步群",
        threadId,
        memberBotIds: [botA.id, botB.id],
        memberFriendIds: [],
        defaultResponder: { kind: "auto" },
        createdAt: Date.now(),
      });
    });

    // 1. Approval gate -> upserts NeedsYouItem("ny_task_<id>", kind: "approval")
    const gated = spawnWorkers(srv.store, {
      parentThreadId: threadId,
      fromBotId: botA.id,
      mode: "parallel",
      title: "重构推送通道",
      approvalRequired: true,
      approved: false,
      workers: [{ role: "后端", task: "实现 HTTP/2 APNs" }],
    });
    expect(gated.ok).toBe(true);
    expect(gated.awaitingApproval).toBe(true);
    const approvalTaskId = gated.taskLineId!;

    const nyAfterGate = srv.store.getSnapshot().needsYou.find((n) => n.id === `ny_task_${approvalTaskId}`);
    expect(nyAfterGate).toBeDefined();
    expect(nyAfterGate?.kind).toBe("approval");
    expect(nyAfterGate?.summary).toBe("待审批：重构推送通道");

    // Approve -> clears NeedsYou immediately
    const approvedRes = approveLiveTaskCard(srv.store, approvalTaskId, { triggerAsync: false });
    expect(approvedRes.ok).toBe(true);
    expect(srv.store.getSnapshot().needsYou.find((n) => n.id === `ny_task_${approvalTaskId}`)).toBeUndefined();

    // 2. Blind pick -> decoupled from Model Lab, upserts NeedsYou("blind_pick"), clears on adopt, saves on save-blind-reference
    const blindSpawn = spawnWorkers(srv.store, {
      parentThreadId: threadId,
      fromBotId: botA.id,
      mode: "blind",
      title: "方案盲评对比",
      approvalRequired: false,
      approved: true,
      triggerAsync: true,
      workers: [
        { role: "候选 A", engine: "claude", model: "claude-sonnet-5", task: "写一个快排" },
        { role: "候选 B", engine: "codex", model: "gpt-6.2-sol", task: "写一个快排" },
      ],
      customWorkerRunner: async (ctx) => `实现结果来自 ${ctx.role} (${ctx.model})`,
      leadCustomRunner: async () => "已完成盲评对比，请选择你喜欢的方案。",
    });
    expect(blindSpawn.ok).toBe(true);
    const blindTaskId = blindSpawn.taskLineId!;

    // Wait for async blind workers + lead summary to settle
    await new Promise<void>((resolve, reject) => {
      const deadline = Date.now() + 4000;
      const poll = () => {
        const snap = srv.store.getSnapshot();
        const tl = snap.taskLines.find((t) => t.id === blindTaskId);
        if (tl?.liveTaskCard?.blindResult?.rankings?.length === 2 && tl.liveTaskCard.phase === "completed") {
          resolve();
          return;
        }
        if (Date.now() > deadline) {
          reject(new Error("Timed out waiting for blind pick completion"));
          return;
        }
        setTimeout(poll, 30);
      };
      poll();
    });

    const snapAfterBlind = srv.store.getSnapshot();
    const blindTl = snapAfterBlind.taskLines.find((t) => t.id === blindTaskId)!;
    expect(blindTl.liveTaskCard?.blindResult?.labRunId).toBeNull();
    expect(blindTl.liveTaskCard?.blindResult?.savedAsReference).toBe(false);
    expect(blindTl.liveTaskCard?.blindResult?.winnerWorkerId).toBeNull();
    expect(listModelLabRuns(tmpDir)).toHaveLength(0);

    const nyBlind = snapAfterBlind.needsYou.find((n) => n.id === `ny_task_${blindTaskId}`);
    expect(nyBlind).toBeDefined();
    expect(nyBlind?.kind).toBe("blind_pick");
    expect(nyBlind?.summary).toBe("待选方案：方案盲评对比");

    // Explicit "Save as Reference" endpoint persists to Model Lab
    const saveRefRes = await api<{ ok: boolean; labRunId: string; savedAsReference: boolean }>(
      `/api/task-cards/${blindTaskId}/save-blind-reference`,
      { method: "POST", body: "{}" },
    );
    expect(saveRefRes.status).toBe(200);
    expect(saveRefRes.body.ok).toBe(true);
    expect(saveRefRes.body.savedAsReference).toBe(true);
    expect(saveRefRes.body.labRunId).toBeTruthy();
    expect(listModelLabRuns(tmpDir)).toHaveLength(1);

    // Adopt winner -> clears NeedsYou
    const firstWorkerId = blindTl.liveTaskCard!.blindResult!.rankings![0]!.workerId;
    const adoptRes = adoptBlindContender(srv.store, blindTaskId, firstWorkerId);
    expect(adoptRes.ok).toBe(true);
    expect(srv.store.getSnapshot().needsYou.find((n) => n.id === `ny_task_${blindTaskId}`)).toBeUndefined();

    // 3. Per-Task Precise Stop: two tasks running in same thread; stopping task1 leaves task2 & botB untouched
    const task1 = spawnWorkers(srv.store, {
      parentThreadId: threadId,
      fromBotId: botA.id,
      mode: "parallel",
      title: "任务一（将被停止）",
      approvalRequired: false,
      approved: true,
      triggerAsync: false,
      workers: [{ role: "Worker1", task: "任务一内容" }],
    });
    const task2 = spawnWorkers(srv.store, {
      parentThreadId: threadId,
      fromBotId: botB.id,
      mode: "parallel",
      title: "任务二（保持运行）",
      approvalRequired: false,
      approved: true,
      triggerAsync: false,
      workers: [{ role: "Worker2", task: "任务二内容" }],
    });
    expect(task1.ok && task2.ok).toBe(true);

    const stopRes = await api<{ ok: boolean; taskLineId: string; stopped: boolean }>(
      `/api/task-cards/${task1.taskLineId}/stop`,
      { method: "POST", body: "{}" },
    );
    expect(stopRes.status).toBe(200);
    expect(stopRes.body.ok).toBe(true);
    expect(stopRes.body.stopped).toBe(true);

    const snapAfterStop = srv.store.getSnapshot();
    const tl1 = snapAfterStop.taskLines.find((t) => t.id === task1.taskLineId);
    const tl2 = snapAfterStop.taskLines.find((t) => t.id === task2.taskLineId);
    expect(tl1?.status).toBe("failed");
    expect(tl2?.status).toBe("running");

    const botAAfter = snapAfterStop.bots.find((b) => b.id === botA.id);
    const botBAfter = snapAfterStop.bots.find((b) => b.id === botB.id);
    expect(botAAfter?.busy).toBe(false);
    // v0.6.10: workers never lock the lead's busy flag; task2's lead keeps its own progress activity, untouched by task1's stop
    expect(botBAfter?.busy).toBe(false);
    expect(botBAfter?.currentActivity ?? "").toContain("统筹执行中");

    const threadMsgs = snapAfterStop.messagesByThread[threadId] ?? [];
    expect(threadMsgs.some((m) => m.kind === "task_card" && m.liveTaskCard?.taskLineId === task1.taskLineId)).toBe(false);
    expect(threadMsgs.some((m) => m.kind === "task_card" && m.liveTaskCard?.taskLineId === task2.taskLineId)).toBe(true);
  });
});
