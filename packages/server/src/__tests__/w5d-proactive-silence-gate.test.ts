import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Bot } from "@3pace/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ThreePaceStore } from "../db.ts";
import {
  PROACTIVE_AUDIT_FILENAME,
  PROACTIVE_STATE_FILENAME,
  ProactiveEngine,
  emitProactiveEvent,
  evaluateSilenceGate,
  hashProactiveSource,
  registerProactiveEngine,
  type ProactiveCandidate,
  type ProactiveEngineState,
} from "../runtime/proactive-engine.ts";
import {
  createAssistantProactiveEngine,
  notifyAssistantChatActivity,
  recheckInboxSource,
  runAssistantHeartbeatOnce,
  saveAssistantHeartbeatConfig,
} from "../runtime/assistant-heartbeat.ts";

function makeCandidate(overrides?: Partial<ProactiveCandidate>): ProactiveCandidate {
  const createdAt = overrides?.createdAt ?? 1_700_000_000_000;
  return {
    id: overrides?.id ?? "event:src_1:",
    layer: overrides?.layer ?? "event",
    sourceId: overrides?.sourceId ?? "src_1",
    sourceKind: overrides?.sourceKind ?? "task_failed",
    ...(overrides?.threadId ? { threadId: overrides.threadId } : {}),
    title: overrides?.title ?? "Build failed",
    body: overrides?.body ?? "Pipeline exited with code 1",
    sourceHash: overrides?.sourceHash ?? hashProactiveSource(["src_1", "open"]),
    createdAt,
    ...(overrides?.staleAfterMs !== undefined ? { staleAfterMs: overrides.staleAfterMs } : {}),
  };
}

function seedAssistant(store: ThreePaceStore): { bot: Bot; dmThreadId: string } {
  const now = Date.now();
  const bot: Bot = {
    id: "bot_w5d_assistant",
    name: "Partner",
    title: "Personal Assistant",
    ownerId: "me",
    ownerName: "Owner",
    ownerDeviceName: "Mac",
    dmThreadId: "thr_dm_w5d_partner",
    engine: "claude",
    model: "claude-sonnet-4-6",
    memoryGeneral: "",
    memoryOwnerPrivate: "",
    systemPrompt: "Helpful personal assistant",
    callPolicy: {
      allowedCallers: ["*"],
      allowChatAndRead: true,
      allowDocAndSheetWrite: true,
      allowShellExecution: true,
      allowMiniAppWrite: true,
      allowBrowserControl: true,
      exposeOwnerPrivateMemoryInGroups: false,
    },
    skillIds: [],
    busy: false,
    createdAt: now,
  };
  store.mutate("seed_w5d_assistant", (snap) => {
    snap.me.name = "Owner";
    snap.me.assistantBotId = bot.id;
    snap.bots.push(bot);
    snap.threads.push({
      id: bot.dmThreadId,
      kind: "bot_dm",
      title: bot.name,
      targetId: bot.id,
      pinned: false,
      hidden: false,
      unreadCount: 0,
      lastMessageAt: now,
      lastMessagePreview: "",
    });
    snap.messagesByThread[bot.dmThreadId] = [];
  });
  return { bot, dmThreadId: bot.dmThreadId };
}

describe("Wave 5 Track D: 3-Layer Proactivity & Pre-Send Silence Gate", () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "3pace-w5d-"));
  });

  afterEach(() => {
    registerProactiveEngine(tmpDir, null);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  describe("evaluateSilenceGate (pure)", () => {
    it("drops with source_missing when recheck returns exists: false", async () => {
      const c = makeCandidate();
      const res = await evaluateSilenceGate(c, () => ({ exists: false }), { now: c.createdAt + 100 });
      expect(res.send).toBe(false);
      if (!res.send) {
        expect(res.reason).toBe("source_missing");
        expect(res.candidateId).toBe(c.id);
        expect(res.audit).toMatchObject({
          candidateId: c.id,
          layer: c.layer,
          decision: "dropped",
          reason: "source_missing",
        });
      }
    });

    it("drops with resolved, acted, and recheck_error in strict order", async () => {
      const c = makeCandidate();

      const resResolved = await evaluateSilenceGate(
        c,
        () => ({ exists: true, resolved: true, actedOn: true }),
        { now: c.createdAt + 100 },
      );
      expect(resResolved.send).toBe(false);
      if (!resResolved.send) {
        expect(resResolved.reason).toBe("resolved");
        expect(resResolved.audit.decision).toBe("dropped");
        expect(resResolved.audit.reason).toBe("resolved");
      }

      const resActed = await evaluateSilenceGate(
        c,
        () => ({ exists: true, actedOn: true }),
        { now: c.createdAt + 100 },
      );
      expect(resActed.send).toBe(false);
      if (!resActed.send) {
        expect(resActed.reason).toBe("acted");
        expect(resActed.audit.decision).toBe("dropped");
        expect(resActed.audit.reason).toBe("acted");
      }

      const resError = await evaluateSilenceGate(
        c,
        () => {
          throw new Error("db unreachable");
        },
        { now: c.createdAt + 100 },
      );
      expect(resError.send).toBe(false);
      if (!resError.send) {
        expect(resError.reason).toBe("recheck_error");
        expect(resError.audit.decision).toBe("dropped");
        expect(resError.audit.reason).toBe("recheck_error");
      }
    });

    it("drops with duplicate when sentHashes already contains sourceId|sourceHash", async () => {
      const c = makeCandidate();
      const state: ProactiveEngineState = {
        version: 1,
        firedCheckpoints: {},
        sentHashes: { [`${c.sourceId}|${c.sourceHash}`]: c.createdAt },
        lastChatActivityAt: {},
        quietReviewDoneFor: {},
        lastPollAt: null,
      };
      const res = await evaluateSilenceGate(
        c,
        () => ({ exists: true, currentHash: c.sourceHash }),
        { state, now: c.createdAt + 1000 },
      );
      expect(res.send).toBe(false);
      if (!res.send) {
        expect(res.reason).toBe("duplicate");
        expect(res.audit.decision).toBe("dropped");
        expect(res.audit.reason).toBe("duplicate");
      }
    });

    it("drops with stale when currentHash differs or candidate exceeds staleAfterMs", async () => {
      const c = makeCandidate({ staleAfterMs: 60_000 });

      const resHashDrift = await evaluateSilenceGate(
        c,
        () => ({ exists: true, currentHash: "different_hash" }),
        { now: c.createdAt + 1000 },
      );
      expect(resHashDrift.send).toBe(false);
      if (!resHashDrift.send) {
        expect(resHashDrift.reason).toBe("stale");
        expect(resHashDrift.audit.decision).toBe("dropped");
        expect(resHashDrift.audit.reason).toBe("stale");
      }

      const resExpired = await evaluateSilenceGate(
        c,
        () => ({ exists: true, currentHash: c.sourceHash }),
        { now: c.createdAt + 60_001 },
      );
      expect(resExpired.send).toBe(false);
      if (!resExpired.send) {
        expect(resExpired.reason).toBe("stale");
        expect(resExpired.audit.decision).toBe("dropped");
        expect(resExpired.audit.reason).toBe("stale");
      }
    });

    it("returns send: true for a clean, fresh source", async () => {
      const c = makeCandidate();
      const res = await evaluateSilenceGate(
        c,
        () => ({ exists: true, currentHash: c.sourceHash }),
        { now: c.createdAt + 1000 },
      );
      expect(res).toEqual({ send: true, candidate: c });
    });
  });

  describe("ProactiveEngine (3-layer flow & persistence)", () => {
    it("deduplicates repeated send() calls and appends sent/dropped audit entries", async () => {
      const deliver = vi.fn();
      const engine = new ProactiveEngine({
        dataDir: tmpDir,
        recheck: (c) => ({ exists: true, currentHash: c.sourceHash }),
        deliver,
      });

      const c = makeCandidate();
      const first = await engine.send(c, c.createdAt + 10);
      const second = await engine.send(c, c.createdAt + 20);

      expect(first.send).toBe(true);
      expect(second.send).toBe(false);
      if (!second.send) {
        expect(second.reason).toBe("duplicate");
      }
      expect(deliver).toHaveBeenCalledTimes(1);

      const audit = engine.readAudit();
      expect(audit).toHaveLength(2);
      expect(audit[0]).toMatchObject({ candidateId: c.id, decision: "sent" });
      expect(audit[1]).toMatchObject({ candidateId: c.id, decision: "dropped", reason: "duplicate" });
      expect(fs.existsSync(path.join(tmpDir, PROACTIVE_STATE_FILENAME))).toBe(true);
      expect(fs.existsSync(path.join(tmpDir, PROACTIVE_AUDIT_FILENAME))).toBe(true);
    });

    it("Layer 2 runCheckpoint is idempotent per date+slot, persists across restarts, and fires next day", async () => {
      const deliver = vi.fn();
      const engine1 = new ProactiveEngine({
        dataDir: tmpDir,
        recheck: (c) => ({ exists: true, currentHash: c.sourceHash }),
        deliver,
      });

      const day1 = new Date(2026, 11, 10, 8, 30, 0);
      const build = vi.fn(() => [
        makeCandidate({
          id: `checkpoint:brief_${day1.getTime()}:08:30`,
          layer: "checkpoint",
          sourceId: `brief_${day1.getTime()}`,
          sourceKind: "briefing",
          createdAt: day1.getTime(),
        }),
      ]);

      const first = await engine1.runCheckpoint("08:30", day1, build);
      expect(first).not.toBeNull();
      expect(first).toHaveLength(1);
      expect(first?.[0]?.send).toBe(true);
      expect(build).toHaveBeenCalledTimes(1);
      expect(engine1.hasCheckpointFired("08:30", day1)).toBe(true);

      // Same date+slot returns null and does not call build
      const second = await engine1.runCheckpoint("08:30", day1, build);
      expect(second).toBeNull();
      expect(build).toHaveBeenCalledTimes(1);

      // Fresh engine instance on same dataDir also sees persisted checkpoint
      const engine2 = new ProactiveEngine({
        dataDir: tmpDir,
        recheck: (c) => ({ exists: true, currentHash: c.sourceHash }),
        deliver,
      });
      const third = await engine2.runCheckpoint("08:30", day1, build);
      expect(third).toBeNull();
      expect(build).toHaveBeenCalledTimes(1);

      // Next day (+24h) fires
      const day2 = new Date(day1.getTime() + 24 * 60 * 60 * 1000);
      const buildDay2 = vi.fn(() => [
        makeCandidate({
          id: `checkpoint:brief_${day2.getTime()}:08:30`,
          layer: "checkpoint",
          sourceId: `brief_${day2.getTime()}`,
          sourceKind: "briefing",
          createdAt: day2.getTime(),
        }),
      ]);
      const fourth = await engine2.runCheckpoint("08:30", day2, buildDay2);
      expect(fourth).not.toBeNull();
      expect(fourth?.[0]?.send).toBe(true);
      expect(buildDay2).toHaveBeenCalledTimes(1);
    });

    it("Layer 3 runQuietReviews fires once per idle period and re-arms on new chat activity", async () => {
      const idle = 20 * 60_000;
      const deliver = vi.fn();
      const engine = new ProactiveEngine({
        dataDir: tmpDir,
        quietReviewIdleMs: idle,
        recheck: (c) => ({ exists: true, currentHash: c.sourceHash }),
        deliver,
      });

      const t0 = 1_700_000_000_000;
      let seq = 0;
      const build = vi.fn((threadId: string) => {
        seq += 1;
        return [
          makeCandidate({
            id: `quiet_review:qr_${seq}:`,
            layer: "quiet_review",
            sourceId: `qr_${seq}`,
            sourceKind: "quiet_review",
            threadId,
            createdAt: t0 + idle * seq,
          }),
        ];
      });

      engine.noteChatActivity("thr_1", t0);

      // Not idle long enough
      await engine.runQuietReviews(t0 + idle - 1, build);
      expect(build).toHaveBeenCalledTimes(0);

      // Exactly at idle threshold -> fires once
      await engine.runQuietReviews(t0 + idle, build);
      expect(build).toHaveBeenCalledTimes(1);
      expect(deliver).toHaveBeenCalledTimes(1);

      // Still same idle period -> does not fire again
      await engine.runQuietReviews(t0 + 2 * idle, build);
      expect(build).toHaveBeenCalledTimes(1);

      // New chat activity re-arms
      const t1 = t0 + 2 * idle + 5000;
      engine.noteChatActivity("thr_1", t1);
      await engine.runQuietReviews(t1 + idle, build);
      expect(build).toHaveBeenCalledTimes(2);
      expect(deliver).toHaveBeenCalledTimes(2);
    });

    it("Layer 1 emitProactiveEvent dispatches via microtask and deduplicates re-emitted events", async () => {
      const deliver = vi.fn();
      const engine = new ProactiveEngine({
        dataDir: tmpDir,
        recheck: (c) => ({ exists: true, currentHash: c.sourceHash }),
        deliver,
      });
      registerProactiveEngine(tmpDir, engine);

      const t = 1_700_000_000_000;
      emitProactiveEvent({ kind: "task_failed", sourceId: "run1", at: t });
      await new Promise((r) => setTimeout(r, 10));
      expect(deliver).toHaveBeenCalledTimes(1);

      // Re-emitting the same event is dropped as duplicate
      emitProactiveEvent({ kind: "task_failed", sourceId: "run1", at: t + 100 });
      await new Promise((r) => setTimeout(r, 10));
      expect(deliver).toHaveBeenCalledTimes(1);

      const audit = engine.readAudit();
      expect(audit).toHaveLength(2);
      expect(audit[0]?.decision).toBe("sent");
      expect(audit[1]).toMatchObject({ decision: "dropped", reason: "duplicate" });
    });

    it("Polling fallback respects pollFallbackMs and resets on handled Layer 1 events", async () => {
      const pollFallbackMs = 30 * 60_000;
      const engine = new ProactiveEngine({
        dataDir: tmpDir,
        pollFallbackMs,
        recheck: (c) => ({ exists: true, currentHash: c.sourceHash }),
        deliver: () => {},
      });

      const t = 1_700_000_000_000;
      expect(engine.shouldPoll(t)).toBe(true);

      engine.markPolled(t);
      expect(engine.shouldPoll(t + 1)).toBe(false);
      expect(engine.shouldPoll(t + pollFallbackMs)).toBe(true);

      const t2 = t + pollFallbackMs + 5000;
      await engine.handleEvent({ kind: "email_received", sourceId: "m1", at: t2 });
      expect(engine.shouldPoll(t2 + 1)).toBe(false);
    });

    it("P1-12: concurrent Promise.all identical send() calls deliver strictly ONCE and release reservation on deliver() failure", async () => {
      let releaseDeliver!: () => void;
      const deliverGate = new Promise<void>((resolve) => {
        releaseDeliver = resolve;
      });
      const deliver = vi.fn(async () => {
        await deliverGate;
      });

      const engine = new ProactiveEngine({
        dataDir: tmpDir,
        recheck: async (c) => {
          await new Promise((r) => setTimeout(r, 5));
          return { exists: true, currentHash: c.sourceHash };
        },
        deliver,
      });

      const c = makeCandidate({ id: "event:race_1:", sourceId: "race_1" });
      const pending = Promise.all([
        engine.send(c, c.createdAt + 10),
        engine.send(c, c.createdAt + 10),
        engine.send(c, c.createdAt + 10),
      ]);
      // Allow all concurrent callers to enter while deliver is still in flight
      await new Promise((r) => setTimeout(r, 20));
      releaseDeliver();
      const results = await pending;

      expect(deliver).toHaveBeenCalledTimes(1);
      const sentResults = results.filter((r) => r.send);
      const droppedResults = results.filter((r) => !r.send);
      expect(sentResults).toHaveLength(1);
      expect(droppedResults).toHaveLength(2);
      for (const d of droppedResults) {
        if (!d.send) expect(d.reason).toBe("duplicate");
      }

      // Failure path: if deliver() throws, in-flight reservation is released and NOT recorded in sentHashes
      let shouldFail = true;
      const flakyDeliver = vi.fn(async () => {
        await new Promise((r) => setTimeout(r, 5));
        if (shouldFail) {
          shouldFail = false;
          throw new Error("transient delivery failure");
        }
      });
      const flakyEngine = new ProactiveEngine({
        dataDir: path.join(tmpDir, "flaky"),
        recheck: (cand) => ({ exists: true, currentHash: cand.sourceHash }),
        deliver: flakyDeliver,
      });
      const c2 = makeCandidate({ id: "event:race_fail:", sourceId: "race_fail" });
      await expect(flakyEngine.send(c2, c2.createdAt + 10)).rejects.toThrow("transient delivery failure");
      expect(flakyEngine.getState().sentHashes).toEqual({});

      // Retry after failure succeeds cleanly
      const retry = await flakyEngine.send(c2, c2.createdAt + 20);
      expect(retry.send).toBe(true);
      expect(flakyDeliver).toHaveBeenCalledTimes(2);
    });
  });

  describe("Heartbeat integration", () => {
    let store: ThreePaceStore;

    beforeEach(() => {
      store = new ThreePaceStore(tmpDir);
    });

    it("deduplicates due briefing slot across two calls and returns checkpoint_already_fired", async () => {
      seedAssistant(store);
      const slotTime = new Date(2026, 11, 10, 9, 2, 0);

      fs.writeFileSync(
        path.join(tmpDir, "gmail-cache.json"),
        JSON.stringify([
          {
            id: "brief_mail_1",
            sourceChannel: "gmail",
            fromName: "Alex <alex@example.com>",
            subject: "Urgent: Q4 launch checklist approval",
            body: "Please confirm the release checklist before noon.",
            unread: true,
            createdAt: slotTime.getTime(),
          },
        ]),
        "utf8",
      );

      saveAssistantHeartbeatConfig(tmpDir, {
        enabled: true,
        proactiveMode: "balanced",
        dailyBriefingTimes: ["09:00", "21:00"],
      });

      const triggerSpy = vi.fn(async () => {});

      const first = await runAssistantHeartbeatOnce(store, tmpDir, {
        now: slotTime,
        triggerBotTurn: triggerSpy,
      });
      expect(first.ok).toBe(true);
      expect(first.wokeAssistantBot).toBe(true);
      expect(first.proactiveLayer).toBe("checkpoint");
      expect(triggerSpy).toHaveBeenCalledTimes(1);

      const second = await runAssistantHeartbeatOnce(store, tmpDir, {
        now: slotTime,
        triggerBotTurn: triggerSpy,
      });
      expect(second.ok).toBe(true);
      expect(second.skipped).toBe(true);
      expect(second.reason).toBe("checkpoint_already_fired");
      expect(second.wokeAssistantBot).toBe(false);
      expect(triggerSpy).toHaveBeenCalledTimes(1);
    });

    it("drops wakeup with silenceDropReason='resolved' when seeded inbox item is marked done before the run", async () => {
      seedAssistant(store);
      const afternoon = new Date(2026, 11, 10, 14, 30, 0);

      // Seed the inbox item matching the incoming urgent email and mark it status='done' before running
      store.mutate("seed_resolved_item", (snap) => {
        (snap.inbox ??= []).push({
          id: "hb_mail_gmail_resolved_mail_1",
          kind: "resource_shared",
          title: "Urgent: invoice payment approval",
          body: "Please approve invoice #901",
          summary: "Please approve invoice #901",
          fromNodeId: "ext_gmail",
          fromName: "Finance <finance@example.com>",
          status: "done" as unknown as "info",
          read: false,
          createdAt: afternoon.getTime() - 1000,
          bucket: "mailbox",
          sourceChannel: "gmail",
        });
      });

      fs.writeFileSync(
        path.join(tmpDir, "gmail-cache.json"),
        JSON.stringify([
          {
            id: "resolved_mail_1",
            sourceChannel: "gmail",
            fromName: "Finance <finance@example.com>",
            subject: "Urgent: invoice payment approval",
            body: "Please approve invoice #901",
            unread: true,
            createdAt: afternoon.getTime(),
          },
        ]),
        "utf8",
      );

      saveAssistantHeartbeatConfig(tmpDir, {
        enabled: true,
        proactiveMode: "balanced",
        dailyBriefingTimes: ["09:00", "21:00"],
      });

      const triggerSpy = vi.fn(async () => {});
      const result = await runAssistantHeartbeatOnce(store, tmpDir, {
        force: true,
        now: afternoon,
        triggerBotTurn: triggerSpy,
      });

      expect(result.ok).toBe(true);
      expect(result.wokeAssistantBot).toBe(false);
      expect(result.silenceDropReason).toBe("resolved");
      expect(triggerSpy).not.toHaveBeenCalled();
    });

    it("recheckInboxSource checks missing, resolved, actedOn (read or thread reply), and currentHash", () => {
      const { dmThreadId } = seedAssistant(store);
      const t0 = 1_700_000_000_000;

      expect(recheckInboxSource(store, makeCandidate({ sourceId: "missing_id", createdAt: t0 }))).toEqual({
        exists: false,
      });

      store.mutate("seed_inbox_items", (snap) => {
        (snap.inbox ??= []).push(
          {
            id: "item_open",
            kind: "resource_shared",
            title: "Open item",
            body: "Details",
            summary: "Details",
            fromNodeId: "local_assistant",
            fromName: "Assistant",
            status: "pending",
            read: false,
            createdAt: t0,
            bucket: "reminders",
            sourceChannel: "internal",
          },
          {
            id: "item_done",
            kind: "resource_shared",
            title: "Done item",
            body: "Done",
            summary: "Done",
            fromNodeId: "local_assistant",
            fromName: "Assistant",
            status: "done" as unknown as "info",
            read: false,
            createdAt: t0,
            bucket: "reminders",
            sourceChannel: "internal",
          },
          {
            id: "item_read",
            kind: "resource_shared",
            title: "Read item",
            body: "Read",
            summary: "Read",
            fromNodeId: "local_assistant",
            fromName: "Assistant",
            status: "pending",
            read: true,
            createdAt: t0,
            bucket: "reminders",
            sourceChannel: "internal",
          },
        );
      });

      const openRecheck = recheckInboxSource(store, makeCandidate({ sourceId: "item_open", createdAt: t0 }));
      expect(openRecheck.exists).toBe(true);
      if (openRecheck.exists) {
        expect(openRecheck.resolved).toBeUndefined();
        expect(openRecheck.actedOn).toBeUndefined();
        expect(openRecheck.currentHash).toBe(hashProactiveSource(["pending", "Details", t0]));
      }

      const doneRecheck = recheckInboxSource(store, makeCandidate({ sourceId: "item_done", createdAt: t0 }));
      expect(doneRecheck).toMatchObject({ exists: true, resolved: true });

      const readRecheck = recheckInboxSource(store, makeCandidate({ sourceId: "item_read", createdAt: t0 }));
      expect(readRecheck).toMatchObject({ exists: true, actedOn: true });

      // Adding a reply in the thread after candidate.createdAt marks actedOn: true
      store.mutate("add_reply", (snap) => {
        snap.messagesByThread[dmThreadId]!.push({
          id: "msg_reply_1",
          threadId: dmThreadId,
          role: "user",
          kind: "text",
          text: "Handled it",
          createdAt: t0 + 5000,
        });
      });
      const repliedRecheck = recheckInboxSource(
        store,
        makeCandidate({ sourceId: "item_open", threadId: dmThreadId, createdAt: t0 }),
      );
      expect(repliedRecheck).toMatchObject({ exists: true, actedOn: true });
    });

    it("preserves excludeRules filtering before candidate creation", async () => {
      seedAssistant(store);
      const afternoon = new Date(2026, 11, 10, 15, 0, 0);

      fs.writeFileSync(
        path.join(tmpDir, "gmail-cache.json"),
        JSON.stringify([
          {
            id: "excluded_urgent_1",
            sourceChannel: "gmail",
            fromName: "CI Bot <ci@github.com>",
            subject: "Urgent: build failed on PR #42",
            body: "GitHub Actions failure",
            unread: true,
            createdAt: afternoon.getTime(),
          },
        ]),
        "utf8",
      );

      saveAssistantHeartbeatConfig(tmpDir, {
        enabled: true,
        proactiveMode: "balanced",
        excludeRules: ["github"],
      });

      const triggerSpy = vi.fn(async () => {});
      const res = await runAssistantHeartbeatOnce(store, tmpDir, {
        force: true,
        now: afternoon,
        triggerBotTurn: triggerSpy,
      });

      expect(res.ok).toBe(true);
      expect(res.createdCount).toBe(0);
      expect(res.wokeAssistantBot).toBe(false);
      expect(triggerSpy).not.toHaveBeenCalled();
    });

    it("P1-13: genuine incoming event flows through eventToCandidate while heartbeat self-push is suppressed, and notifyAssistantChatActivity arms quiet review only on user role", async () => {
      const { dmThreadId } = seedAssistant(store);
      const t0 = 1_700_000_000_000;

      store.mutate("seed_p1_13_items", (snap) => {
        (snap.inbox ??= []).push(
          {
            id: "hb_mail_gmail_real_1",
            kind: "resource_shared",
            title: "Urgent: contract review",
            body: "Please review today",
            summary: "Please review today",
            fromNodeId: "ext_gmail",
            fromName: "Partner <partner@example.com>",
            status: "info",
            read: false,
            createdAt: t0,
            bucket: "mailbox",
            sourceChannel: "gmail",
          },
          {
            id: "hb_rem_plan_self_1",
            kind: "resource_shared",
            title: "即将到期计划 · Standup",
            body: "将于 10 分钟内到期",
            summary: "将于 10 分钟内到期",
            fromNodeId: "local_assistant",
            fromName: "个人助理",
            status: "pending",
            read: false,
            createdAt: t0,
            bucket: "reminders",
            sourceChannel: "internal",
          },
        );
      });

      const delivered: ProactiveCandidate[] = [];
      const engine = createAssistantProactiveEngine(store, tmpDir, {
        deliver: (c) => {
          delivered.push(c);
        },
        quietReviewIdleMs: 10_000,
      });
      registerProactiveEngine(tmpDir, engine);

      // Self-push marked fromHeartbeatPush: true MUST be suppressed
      const selfPushRes = await engine.handleEvent({
        kind: "custom",
        sourceId: "hb_rem_plan_self_1",
        payload: {
          title: "即将到期计划 · Standup",
          summary: "将于 10 分钟内到期",
          category: "proactive_push",
          fromHeartbeatPush: true,
        },
        at: t0 + 100,
      });
      expect(selfPushRes).toBeNull();
      expect(delivered).toHaveLength(0);

      // Genuine incoming email event (no fromHeartbeatPush: true) MUST flow through and deliver
      const realEventRes = await engine.handleEvent({
        kind: "email_received",
        sourceId: "hb_mail_gmail_real_1",
        payload: {
          title: "Urgent: contract review",
          summary: "Please review today",
          bucket: "mailbox",
          category: "email",
          urgent: true,
        },
        at: t0 + 200,
      });
      expect(realEventRes).not.toBeNull();
      expect(realEventRes?.send).toBe(true);
      expect(delivered).toHaveLength(1);
      expect(delivered[0]?.sourceId).toBe("hb_mail_gmail_real_1");

      // notifyAssistantChatActivity ignores bot/system messages and arms quiet review only on real user activity
      expect(notifyAssistantChatActivity(store, dmThreadId, "bot", { dataDir: tmpDir, at: t0 })).toBe(false);
      expect(notifyAssistantChatActivity(store, dmThreadId, "system", { dataDir: tmpDir, at: t0 })).toBe(false);
      expect(engine.getState().lastChatActivityAt[dmThreadId]).toBeUndefined();

      expect(notifyAssistantChatActivity(store, dmThreadId, "user", { dataDir: tmpDir, at: t0 + 1000 })).toBe(true);
      expect(engine.getState().lastChatActivityAt[dmThreadId]).toBe(t0 + 1000);
    });

    it("P1-14: bot/system DM messages do NOT suppress unread alerts, while a real user reply DOES", async () => {
      const { bot, dmThreadId } = seedAssistant(store);
      const t0 = 1_700_000_000_000;

      store.mutate("seed_p1_14_alert", (snap) => {
        (snap.inbox ??= []).push({
          id: "alert_unread_1",
          kind: "resource_shared",
          title: "Urgent production alert",
          body: "Disk usage at 95%",
          summary: "Disk usage at 95%",
          fromNodeId: "ext_gmail",
          fromName: "Ops <ops@example.com>",
          status: "pending",
          read: false,
          createdAt: t0,
          bucket: "reminders",
          sourceChannel: "internal",
          metadata: {
            threadId: dmThreadId,
            messageId: "msg_alert_origin_1",
          },
        });
        // Add unrelated bot and system messages AFTER t0
        snap.messagesByThread[dmThreadId]!.push(
          {
            id: "msg_bot_chatter_1",
            threadId: dmThreadId,
            role: "bot",
            senderBotId: bot.id,
            senderName: bot.name,
            kind: "text",
            text: "Daily status check complete",
            createdAt: t0 + 1000,
          },
          {
            id: "msg_sys_notice_1",
            threadId: dmThreadId,
            role: "system",
            kind: "text",
            text: "Background sync finished",
            createdAt: t0 + 2000,
          },
          // User reply explicitly targeting a different message should not suppress correlated alert
          {
            id: "msg_user_other_1",
            threadId: dmThreadId,
            role: "user",
            kind: "text",
            text: "Thanks for the earlier summary",
            replyToId: "msg_unrelated_999",
            createdAt: t0 + 2500,
          },
        );
      });

      const candidate = makeCandidate({
        id: "event:alert_unread_1:",
        sourceId: "alert_unread_1",
        threadId: dmThreadId,
        sourceHash: hashProactiveSource(["pending", "Disk usage at 95%", t0]),
        createdAt: t0,
      });

      const beforeUserReply = recheckInboxSource(store, candidate);
      expect(beforeUserReply.exists).toBe(true);
      if (beforeUserReply.exists) {
        expect(beforeUserReply.actedOn).toBeUndefined();
      }
      const gateBefore = await evaluateSilenceGate(candidate, (c) => recheckInboxSource(store, c), {
        now: t0 + 3000,
      });
      expect(gateBefore.send).toBe(true);

      // Now add a real role === "user" reply in the DM after t0
      store.mutate("add_real_user_reply", (snap) => {
        snap.messagesByThread[dmThreadId]!.push({
          id: "msg_user_reply_1",
          threadId: dmThreadId,
          role: "user",
          kind: "text",
          text: "On it, clearing disk space now",
          createdAt: t0 + 4000,
        });
      });

      const afterUserReply = recheckInboxSource(store, candidate);
      expect(afterUserReply).toMatchObject({ exists: true, actedOn: true });
      const gateAfter = await evaluateSilenceGate(candidate, (c) => recheckInboxSource(store, c), {
        now: t0 + 5000,
      });
      expect(gateAfter.send).toBe(false);
      if (!gateAfter.send) {
        expect(gateAfter.reason).toBe("acted");
      }
    });
  });
});
