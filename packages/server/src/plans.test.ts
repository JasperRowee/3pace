import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AppBootstrapSnapshot } from "@3pace/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type RunningThreePaceServer, startThreePaceServer } from "./index.ts";
import type { PlanItem } from "./runtime/plans.ts";

describe("Plans API (/api/plans)", () => {
  let tmpDir: string;
  let srv: RunningThreePaceServer;

  beforeEach(async () => {
    process.env.THREE_PACE_DEMO_SEED = "1";
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "3pace-plans-test-"));
    srv = await startThreePaceServer({ port: 0, host: "127.0.0.1", dataDir: tmpDir });
  });

  afterEach(async () => {
    await srv.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  async function api<T = Record<string, unknown>>(
    pathname: string,
    init?: RequestInit,
  ): Promise<{ status: number; body: T }> {
    const res = await fetch(`${srv.baseUrl}${pathname}`, {
      ...init,
      headers: {
        "Content-Type": "application/json",
        Origin: "http://localhost:15300",
        ...(init?.headers ?? {}),
      },
    });
    const body = (await res.json()) as T;
    return { status: res.status, body };
  }

  it("supports full CRUD lifecycle and persists atomically to plans.json", async () => {
    const initial = await api<{ ok: boolean; plans: PlanItem[] }>("/api/plans");
    expect(initial.status).toBe(200);
    expect(initial.body.ok).toBe(true);
    expect(initial.body.plans).toEqual([]);

    // Rejects empty title
    const invalid = await api<{ ok: boolean; error: string }>("/api/plans", {
      method: "POST",
      body: JSON.stringify({ title: "   " }),
    });
    expect(invalid.status).toBe(400);
    expect(invalid.body.ok).toBe(false);

    // Create plan
    const dueAt = Date.now() + 3_600_000;
    const created = await api<{ ok: boolean; plan: PlanItem }>("/api/plans", {
      method: "POST",
      body: JSON.stringify({
        title: "整理本周产品发布清单",
        note: "包含桌面端与移动端回归项",
        dueAt,
        repeatRule: "weekdays",
        priority: "high",
      }),
    });
    expect(created.status).toBe(200);
    expect(created.body.ok).toBe(true);
    const plan = created.body.plan;
    expect(plan.id).toMatch(/^plan_/);
    expect(plan.title).toBe("整理本周产品发布清单");
    expect(plan.note).toBe("包含桌面端与移动端回归项");
    expect(plan.dueAt).toBe(dueAt);
    expect(plan.repeatRule).toBe("weekdays");
    expect(plan.priority).toBe("high");
    expect(plan.status).toBe("todo");
    expect(plan.completedAt).toBeNull();

    // Verify persisted to <dataDir>/plans.json
    const plansFile = path.join(tmpDir, "plans.json");
    expect(fs.existsSync(plansFile)).toBe(true);
    const persisted = JSON.parse(fs.readFileSync(plansFile, "utf8")) as PlanItem[];
    expect(persisted).toHaveLength(1);
    expect(persisted[0]?.id).toBe(plan.id);

    // List returns created plan
    const listed = await api<{ ok: boolean; plans: PlanItem[] }>("/api/plans");
    expect(listed.status).toBe(200);
    expect(listed.body.plans.map((p) => p.id)).toEqual([plan.id]);

    // Patch fields & mark done
    const patchedDone = await api<{ ok: boolean; plan: PlanItem }>(`/api/plans/${plan.id}`, {
      method: "PATCH",
      body: JSON.stringify({
        title: "整理本周产品发布清单（终稿）",
        priority: "normal",
        repeatRule: "weekly",
        status: "done",
      }),
    });
    expect(patchedDone.status).toBe(200);
    expect(patchedDone.body.ok).toBe(true);
    expect(patchedDone.body.plan.title).toBe("整理本周产品发布清单（终稿）");
    expect(patchedDone.body.plan.priority).toBe("normal");
    expect(patchedDone.body.plan.repeatRule).toBe("weekly");
    expect(patchedDone.body.plan.status).toBe("done");
    expect(typeof patchedDone.body.plan.completedAt).toBe("number");

    // Reopen clears completedAt
    const reopened = await api<{ ok: boolean; plan: PlanItem }>(`/api/plans/${plan.id}`, {
      method: "PATCH",
      body: JSON.stringify({ status: "todo", note: null }),
    });
    expect(reopened.status).toBe(200);
    expect(reopened.body.plan.status).toBe("todo");
    expect(reopened.body.plan.completedAt).toBeNull();
    expect(reopened.body.plan.note).toBeUndefined();

    // 404 on unknown patch
    const missingPatch = await api<{ ok: boolean }>("/api/plans/plan_does_not_exist", {
      method: "PATCH",
      body: JSON.stringify({ title: "nope" }),
    });
    expect(missingPatch.status).toBe(404);

    // Delete plan
    const deleted = await api<{ ok: boolean; deletedId: string }>(`/api/plans/${plan.id}`, {
      method: "DELETE",
    });
    expect(deleted.status).toBe(200);
    expect(deleted.body.ok).toBe(true);
    expect(deleted.body.deletedId).toBe(plan.id);

    // 404 on second delete
    const deletedAgain = await api<{ ok: boolean }>(`/api/plans/${plan.id}`, {
      method: "DELETE",
    });
    expect(deletedAgain.status).toBe(404);

    const afterDelete = await api<{ ok: boolean; plans: PlanItem[] }>("/api/plans");
    expect(afterDelete.body.plans).toEqual([]);
  });

  it("dispatches a plan to default assistant bot and explicit bot DM threads", async () => {
    const boot = await api<AppBootstrapSnapshot>("/api/bootstrap");
    const snap = boot.body;
    const defaultBot =
      snap.bots.find((b) => b.id === snap.me.assistantBotId) ?? snap.bots[0]!;
    const secondBot = snap.bots.find((b) => b.id !== defaultBot.id) ?? defaultBot;

    const created = await api<{ ok: boolean; plan: PlanItem }>("/api/plans", {
      method: "POST",
      body: JSON.stringify({
        title: "检查夜间构建日志并汇报异常",
        note: "重点看 server 单测",
        priority: "high",
      }),
    });
    const planId = created.body.plan.id;

    // Dispatch without explicit botId -> uses default assistant bot DM thread
    const dispatchedDefault = await api<{
      ok: boolean;
      threadId: string;
      messageId: string;
      botId: string;
      plan: PlanItem;
    }>(`/api/plans/${planId}/dispatch`, {
      method: "POST",
      body: JSON.stringify({}),
    });
    expect(dispatchedDefault.status).toBe(200);
    expect(dispatchedDefault.body.ok).toBe(true);
    expect(dispatchedDefault.body.threadId).toBe(defaultBot.dmThreadId);
    expect(dispatchedDefault.body.messageId).toBeTruthy();
    expect(dispatchedDefault.body.plan.linkedBotId).toBe(defaultBot.id);
    expect(dispatchedDefault.body.plan.linkedThreadId).toBe(defaultBot.dmThreadId);

    // Verify message exists in that thread
    const afterDefault = await api<AppBootstrapSnapshot>("/api/bootstrap");
    const defaultMsgs = afterDefault.body.messagesByThread[defaultBot.dmThreadId] ?? [];
    const postedMsg = defaultMsgs.find((m) => m.id === dispatchedDefault.body.messageId);
    expect(postedMsg).toBeTruthy();
    expect(postedMsg?.text).toContain("检查夜间构建日志并汇报异常");
    expect(postedMsg?.text).toContain("重点看 server 单测");

    // Dispatch with explicit secondBot -> routes to secondBot's DM thread
    const dispatchedExplicit = await api<{
      ok: boolean;
      threadId: string;
      messageId: string;
      plan: PlanItem;
    }>(`/api/plans/${planId}/dispatch`, {
      method: "POST",
      body: JSON.stringify({ botId: secondBot.id }),
    });
    expect(dispatchedExplicit.status).toBe(200);
    expect(dispatchedExplicit.body.ok).toBe(true);
    expect(dispatchedExplicit.body.threadId).toBe(secondBot.dmThreadId);
    expect(dispatchedExplicit.body.messageId).toBeTruthy();
    expect(dispatchedExplicit.body.plan.linkedBotId).toBe(secondBot.id);
    expect(dispatchedExplicit.body.plan.linkedThreadId).toBe(secondBot.dmThreadId);

    // 404 for unknown plan
    const missingDispatch = await api<{ ok: boolean }>("/api/plans/plan_missing/dispatch", {
      method: "POST",
      body: JSON.stringify({}),
    });
    expect(missingDispatch.status).toBe(404);
  });
});
