import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { AppBootstrapSnapshot } from "@3pace/shared";
import { releaseLeadAfterTurnInDraft } from "../ai/runner.ts";
import { postThreadMessage } from "../chat-engine.ts";
import { type RunningThreePaceServer, startThreePaceServer } from "../index.ts";
import { spawnWorkers } from "../runtime/assignments.ts";

/**
 * v0.6.10 rule: background workers never lock the lead. A planning turn that dispatched its plan — through the MCP
 * `spawn_workers` tool during the turn OR through the server-parsed plan afterwards — releases the lead when the turn
 * ends; only another active turn of the lead itself keeps it busy. While the workers still run, a message to the lead
 * from another conversation is a normal turn, never queued behind the workers / answered by the front desk.
 */
describe("lead is released after a planning turn dispatches workers", () => {
  let tmpDir: string;
  let srv: RunningThreePaceServer;
  const saved = { seed: process.env.THREE_PACE_DEMO_SEED, test: process.env.THREE_PACE_TEST_MODE };
  beforeEach(async () => {
    process.env.THREE_PACE_TEST_MODE = "1";
    process.env.THREE_PACE_DEMO_SEED = "1";
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "3pace-lead-release-"));
    srv = await startThreePaceServer({ port: 0, host: "127.0.0.1", dataDir: tmpDir });
  });
  afterEach(async () => {
    await srv.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
    for (const [k, v] of [["THREE_PACE_DEMO_SEED", saved.seed], ["THREE_PACE_TEST_MODE", saved.test]] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
  async function until(cond: () => boolean, ms = 3000) {
    const t0 = Date.now();
    while (!cond()) {
      if (Date.now() - t0 > ms) throw new Error("condition not met in time");
      await wait(10);
    }
  }

  it("MCP spawn_workers dispatch: workers still running, the lead is free and answers another conversation normally", async () => {
    const snap0 = srv.store.getSnapshot();
    const group = snap0.groups[0]!;
    const lead = snap0.bots[0]!;
    let releaseWorkers!: () => void;
    const workersGate = new Promise<void>((r) => (releaseWorkers = r));
    let dispatched = false;

    postThreadMessage(
      srv.store,
      group.threadId,
      { text: "请拆单并行执行架构升级", targetBotId: lead.id, rhythmId: "parallel" },
      {
        customRunner: async () => {
          // what the collab MCP `spawn_workers` tool does mid-turn: dispatch onto this turn's own TaskLine
          const own = [...(srv.store.getSnapshot().taskLines ?? [])]
            .reverse()
            .find((t) => t.threadId === group.threadId && t.status === "running");
          expect(own).toBeDefined();
          const res = spawnWorkers(srv.store, {
            parentThreadId: group.threadId,
            fromBotId: lead.id,
            mode: "parallel",
            title: "MCP 派发的并行任务",
            approvalRequired: false,
            approved: true,
            taskLineId: own!.id,
            triggerAsync: true,
            workers: [{ role: "后端", task: "实现队列" }],
            customWorkerRunner: async () => {
              await workersGate;
              return "完成";
            },
            leadCustomRunner: async () => "汇总完成",
          });
          dispatched = res.ok;
          return "已通过 spawn_workers 派发";
        },
      },
    );

    await until(() => dispatched);
    // the planning turn is over; its worker is still running
    await until(() => (srv.store.getSnapshot().messagesByThread[group.threadId] ?? []).some((m) => m.kind === "task_card" && m.liveTaskCard?.title === "MCP 派发的并行任务"));
    await wait(150);
    const mid = srv.store.getSnapshot();
    const tl = (mid.taskLines ?? []).find((t) => t.liveTaskCard?.title === "MCP 派发的并行任务");
    expect(tl?.status).toBe("running");
    const leadMid = mid.bots.find((b) => b.id === lead.id)!;
    expect(leadMid.busy).toBe(false);

    // another conversation reaches the lead while the worker runs: a normal turn, not the front desk / queue
    let sessionRole: string | undefined = "unset";
    let answered = false;
    postThreadMessage(
      srv.store,
      lead.dmThreadId!,
      { text: "顺便问一下进度", targetBotId: lead.id },
      {
        customRunner: async (ctx) => {
          sessionRole = ctx.sessionRole;
          answered = true;
          return "在跑";
        },
      },
    );
    await until(() => answered);
    expect(sessionRole).not.toBe("front");

    releaseWorkers();
    await until(() => (srv.store.getSnapshot().taskLines ?? []).find((t) => t.id === tl!.id)?.status === "done");
    expect(srv.store.getSnapshot().bots.find((b) => b.id === lead.id)?.busy).toBe(false);
  }, 15_000);
});

describe("releaseLeadAfterTurnInDraft · the one rule for every dispatch / completion path", () => {
  const draftWith = (bot: Record<string, unknown>) =>
    ({ bots: [{ id: "b1", busy: true, turnPhase: "thinking", activeThreadId: "th", activeSurface: "chat", currentActivity: "正在规划拆解任务：x", ...bot }] }) as unknown as AppBootstrapSnapshot;
  const lead = (d: AppBootstrapSnapshot) => d.bots[0]!;

  it("workers still running: the lead is released, progress stays visible as activity", () => {
    const d = draftWith({});
    releaseLeadAfterTurnInDraft(d, "b1", "th", { hasOtherActiveRuns: false, awaitingApproval: false, workersActive: true });
    expect(lead(d)).toMatchObject({ busy: false, turnPhase: "idle", activeThreadId: null, activeSurface: null, currentActivity: "派单协作中" });
    const d2 = draftWith({ currentActivity: "统筹执行中 · 已完成 1/3" });
    releaseLeadAfterTurnInDraft(d2, "b1", "th", { hasOtherActiveRuns: false, awaitingApproval: false, workersActive: true });
    expect(lead(d2).currentActivity).toBe("统筹执行中 · 已完成 1/3");
  });

  it("gated plan: released and waiting for approval in its thread", () => {
    const d = draftWith({});
    releaseLeadAfterTurnInDraft(d, "b1", "th", { hasOtherActiveRuns: false, awaitingApproval: true, workersActive: false });
    expect(lead(d)).toMatchObject({ busy: false, turnPhase: "waiting_approval", activeThreadId: "th", currentActivity: "等你拍板" });
  });

  it("nothing left: fully idle", () => {
    const d = draftWith({});
    releaseLeadAfterTurnInDraft(d, "b1", "th", { hasOtherActiveRuns: false, awaitingApproval: false, workersActive: false });
    expect(lead(d)).toMatchObject({ busy: false, turnPhase: "idle", currentActivity: null });
  });

  it("only another active turn of the lead itself keeps it busy (state untouched)", () => {
    const d = draftWith({});
    releaseLeadAfterTurnInDraft(d, "b1", "th", { hasOtherActiveRuns: true, awaitingApproval: false, workersActive: true });
    expect(lead(d)).toMatchObject({ busy: true, turnPhase: "thinking", activeThreadId: "th" });
  });
});
