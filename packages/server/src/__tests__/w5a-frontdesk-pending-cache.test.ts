import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Bot, Message } from "@3pace/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  buildSplitPromptContext,
  buildStaticPromptPrefix,
  hashStaticPromptPrefix,
} from "../ai/prompt-context.ts";
import {
  __resetFrontDeskGuardForTests,
  beginFrontDeskTurn,
  checkFrontDeskLatency,
  checkFrontDeskToolCall,
  endFrontDeskTurn,
  getFrontDeskTurnState,
  hasActiveFrontDeskTimer,
  isFrontDeskLightTool,
  scheduleFrontDeskLatencyTimer,
} from "../chat/front-desk-guard.ts";
import {
  ackInterruptionApplied,
  classifyUserInterruption,
  clearBotTurnQueue,
  enqueueBotTurn,
  getBotTurnQueueLength,
  getInterruptionDeliveryState,
  routeUserInterruption,
  scheduleAssignmentTurn,
} from "../chat/turn-queue.ts";
import { ThreePaceStore } from "../db.ts";
import {
  PENDING_LEDGER_FILENAME,
  PendingLedger,
  __resetPendingLedgerCacheForTests,
  getPendingLedger,
} from "../runtime/pending-ledger.ts";
import { invokeRegisteredTool } from "../tool-registry.ts";

function seedBot(store: ThreePaceStore, botId = "bot_worker_1"): { bot: Bot; threadId: string } {
  const now = Date.now();
  const threadId = `thr_dm_${botId}`;
  const bot: Bot = {
    id: botId,
    name: "WorkerBot",
    title: "Engineer",
    ownerId: "me",
    ownerName: "Owner",
    ownerDeviceName: "Mac",
    dmThreadId: threadId,
    engine: "claude",
    model: "claude-sonnet-4-6",
    maxConcurrency: 1,
    memoryGeneral: "Prefer concise answers.",
    memoryOwnerPrivate: "",
    systemPrompt: "Helpful engineering teammate.",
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
  store.mutate("seed_w5a_bot", (snap) => {
    snap.me.name = "Owner";
    snap.bots.push(bot);
    snap.threads.push({
      id: threadId,
      kind: "bot_dm",
      title: bot.name,
      targetId: bot.id,
      pinned: false,
      hidden: false,
      unreadCount: 0,
      lastMessageAt: now,
      lastMessagePreview: "",
    });
    snap.messagesByThread[threadId] = [];
  });
  return { bot, threadId };
}

function makeUserMsg(threadId: string, id: string, text: string): Message {
  return {
    id,
    threadId,
    role: "user",
    kind: "text",
    senderName: "Owner",
    text,
    createdAt: Date.now(),
  };
}

function createDeferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

describe("Wave 5 Track A: Front-Desk Guard, Pending Ledger, Interruption Routing & Immutable Prefix", () => {
  let tmpDir: string;
  let store: ThreePaceStore;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "3pace-w5a-"));
    store = new ThreePaceStore(tmpDir);
    __resetFrontDeskGuardForTests();
    __resetPendingLedgerCacheForTests();
  });

  afterEach(() => {
    clearBotTurnQueue(store);
    __resetFrontDeskGuardForTests();
    __resetPendingLedgerCacheForTests();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  describe("Front-Desk Guard", () => {
    it("denies heavy tools, mcp__ tools, and non-whitelisted tools with escalate: true", () => {
      const t = "thr_guard_1";
      const b = "bot_guard_1";
      beginFrontDeskTurn(t, b);

      expect(isFrontDeskLightTool("web_search")).toBe(true);
      expect(isFrontDeskLightTool("bash")).toBe(false);
      expect(isFrontDeskLightTool("mcp__x__y")).toBe(false);

      expect(checkFrontDeskToolCall(t, b, "bash")).toEqual({
        allow: false,
        reason: "heavy_tool",
        escalate: true,
      });
      expect(checkFrontDeskToolCall(t, b, "mcp__x__y")).toEqual({
        allow: false,
        reason: "heavy_tool",
        escalate: true,
      });
      expect(checkFrontDeskToolCall(t, b, "unknown_tool")).toEqual({
        allow: false,
        reason: "not_whitelisted",
        escalate: true,
      });

      const ended = endFrontDeskTurn(t, b);
      expect(ended?.escalated).toBe(true);
      expect(ended?.toolCalls).toBe(0);
    });

    it("enforces maxToolCalls cap on allowed light tools", () => {
      const t = "thr_guard_2";
      const b = "bot_guard_2";
      beginFrontDeskTurn(t, b, { maxToolCalls: 2 });

      expect(checkFrontDeskToolCall(t, b, "web_search")).toEqual({ allow: true });
      expect(checkFrontDeskToolCall(t, b, "web_search")).toEqual({ allow: true });
      expect(checkFrontDeskToolCall(t, b, "web_search")).toEqual({
        allow: false,
        reason: "tool_cap_exceeded",
        escalate: true,
      });
    });

    it("marks softLatencyExceeded past softLatencyMs without killing the turn", () => {
      const t = "thr_guard_3";
      const b = "bot_guard_3";
      const start = 1_700_000_000_000;
      beginFrontDeskTurn(t, b, undefined, start);

      expect(checkFrontDeskLatency(t, b, start + 8_000).exceeded).toBe(false);
      expect(checkFrontDeskLatency(t, b, start + 8_001).exceeded).toBe(true);

      const finalState = endFrontDeskTurn(t, b);
      expect(finalState?.softLatencyExceeded).toBe(true);
    });

    it("P1-02: isolates concurrent front-desk turns and timers by unique turnId for the same thread+bot", async () => {
      const t = "thr_guard_concurrent";
      const b = "bot_guard_concurrent";
      const start = 1_700_000_000_000;

      const s1 = beginFrontDeskTurn(t, b, { maxToolCalls: 2, softLatencyMs: 25, turnId: "turn_1" }, start);
      const s2 = beginFrontDeskTurn(t, b, { maxToolCalls: 3, softLatencyMs: 500, turnId: "turn_2" }, start);
      expect(s1.key).not.toBe(s2.key);

      scheduleFrontDeskLatencyTimer(t, b, "turn_1");
      scheduleFrontDeskLatencyTimer(t, b, "turn_2");
      expect(hasActiveFrontDeskTimer(t, b, "turn_1")).toBe(true);
      expect(hasActiveFrontDeskTimer(t, b, "turn_2")).toBe(true);

      // Mutating turn_1 must not affect turn_2
      expect(checkFrontDeskToolCall(t, b, "web_search", start + 1, "turn_1")).toEqual({ allow: true });
      expect(checkFrontDeskToolCall(t, b, "bash", start + 2, "turn_1")).toEqual({
        allow: false,
        reason: "heavy_tool",
        escalate: true,
      });
      expect(getFrontDeskTurnState(t, b, "turn_1")?.escalated).toBe(true);
      expect(getFrontDeskTurnState(t, b, "turn_2")?.escalated).toBe(false);
      expect(getFrontDeskTurnState(t, b, "turn_2")?.toolCalls).toBe(0);

      // Ending turn_2 clears ONLY turn_2's state & timer; turn_1's timer still fires
      const ended2 = endFrontDeskTurn(t, b, "turn_2");
      expect(ended2?.turnId).toBe("turn_2");
      expect(hasActiveFrontDeskTimer(t, b, "turn_2")).toBe(false);
      expect(hasActiveFrontDeskTimer(t, b, "turn_1")).toBe(true);

      await new Promise((r) => setTimeout(r, 45));
      expect(getFrontDeskTurnState(t, b, "turn_1")?.softLatencyExceeded).toBe(true);
      const ended1 = endFrontDeskTurn(t, b, "turn_1");
      expect(ended1?.softLatencyExceeded).toBe(true);
      expect(ended1?.escalated).toBe(true);
    });

    it("P0-01: preserves readOnly ceiling on front-desk latency escalation and runs onTurnComplete at most once", async () => {
      const { bot, threadId } = seedBot(store, "bot_fd_p0_01");
      const observedReadOnly: Array<boolean | undefined> = [];
      const done = createDeferred();
      const onTurnComplete = vi.fn(() => {
        done.resolve();
      });

      let callIdx = 0;
      scheduleAssignmentTurn(
        store,
        {
          threadId,
          bot,
          userMsg: makeUserMsg(threadId, "msg_fd_ro", "请检查状态"),
          promptText: "请检查状态",
          isGroup: false,
          sessionRole: "front",
          readOnly: true,
          customRunner: async (ctx) => {
            const idx = ++callIdx;
            observedReadOnly.push((ctx as { readOnly?: boolean }).readOnly);
            if (idx === 1) {
              // Exceed the 25ms soft latency budget so front-desk escalates to worker
              await new Promise((r) => setTimeout(r, 55));
              return "front slow ack";
            }
            return "worker escalated answer";
          },
          onTurnComplete,
        },
        { frontDeskBudget: { softLatencyMs: 25 }, turnId: "fd_p0_ro_1" },
      );

      await Promise.race([
        done.promise,
        new Promise<void>((_, reject) => setTimeout(() => reject(new Error("Timed out waiting for escalation")), 2000)),
      ]);
      // Give any stray callbacks a tick to fire if buggy
      await new Promise((r) => setTimeout(r, 40));

      expect(callIdx).toBe(2);
      // Both front-desk turn AND escalated worker turn MUST remain readOnly: true
      expect(observedReadOnly).toEqual([true, true]);
      // Assignment completion callback MUST execute AT MOST ONCE
      expect(onTurnComplete).toHaveBeenCalledTimes(1);
    });

    it("P1-02 + P0-01: concurrent front-desk consultations on the same thread+bot do not clear each other's timers", async () => {
      const { bot, threadId } = seedBot(store, "bot_fd_conc_sched");
      const slowDone = createDeferred();
      const fastDone = createDeferred();
      const slowComplete = vi.fn(() => slowDone.resolve());
      const fastComplete = vi.fn(() => fastDone.resolve());

      const slowReadOnlyFlags: Array<boolean | undefined> = [];
      let slowRuns = 0;
      let fastRuns = 0;

      // Slow consultation exceeds 30ms budget -> should escalate with readOnly: true
      scheduleAssignmentTurn(
        store,
        {
          threadId,
          bot,
          userMsg: makeUserMsg(threadId, "msg_fd_slow", "slow query"),
          promptText: "slow query",
          isGroup: false,
          sessionRole: "front",
          readOnly: true,
          customRunner: async (ctx) => {
            const idx = ++slowRuns;
            slowReadOnlyFlags.push((ctx as { readOnly?: boolean }).readOnly);
            if (idx === 1) {
              await new Promise((r) => setTimeout(r, 70));
              return "slow front";
            }
            return "slow worker";
          },
          onTurnComplete: slowComplete,
        },
        { frontDeskBudget: { softLatencyMs: 30 }, turnId: "fd_slow_turn" },
      );

      // Fast consultation finishes in 10ms on the SAME thread+bot -> must NOT clear slow turn's state/timer
      scheduleAssignmentTurn(
        store,
        {
          threadId,
          bot,
          userMsg: makeUserMsg(threadId, "msg_fd_fast", "fast query"),
          promptText: "fast query",
          isGroup: false,
          sessionRole: "front",
          readOnly: true,
          customRunner: async () => {
            fastRuns += 1;
            await new Promise((r) => setTimeout(r, 10));
            return "fast front";
          },
          onTurnComplete: fastComplete,
        },
        { frontDeskBudget: { softLatencyMs: 200 }, turnId: "fd_fast_turn" },
      );

      await Promise.race([
        Promise.all([fastDone.promise, slowDone.promise]),
        new Promise<void>((_, reject) => setTimeout(() => reject(new Error("Timed out waiting for concurrent turns")), 2500)),
      ]);
      await new Promise((r) => setTimeout(r, 40));

      expect(fastRuns).toBe(1);
      expect(fastComplete).toHaveBeenCalledTimes(1);
      expect(slowRuns).toBe(2);
      expect(slowReadOnlyFlags).toEqual([true, true]);
      expect(slowComplete).toHaveBeenCalledTimes(1);
    });

    it("blocks heavy tools in invokeRegisteredTool with FRONT_DESK_HEAVY_TOOL_BLOCKED while a front-desk guard turn is active", () => {
      const { bot, threadId } = seedBot(store, "bot_fd_tool_block");
      beginFrontDeskTurn(threadId, bot.id);
      try {
        const blocked = invokeRegisteredTool(store, {
          tool: "shell_exec",
          threadId,
          botId: bot.id,
          callerUserId: "me",
          args: { command: "echo hi" },
          _skipAsyncDispatch: true,
        });
        expect(blocked.ok).toBe(false);
        expect(blocked.status).toBe("confirmation_required");
        expect(blocked.code).toBe("FRONT_DESK_HEAVY_TOOL_BLOCKED");
        expect(blocked.reason).toContain("shell_exec");
        expect(getFrontDeskTurnState(threadId, bot.id)?.escalated).toBe(true);
      } finally {
        endFrontDeskTurn(threadId, bot.id);
      }
    });
  });

  describe("Pending Ledger", () => {
    it("persists items atomically with no leftover .tmp files", () => {
      const now = 1_700_000_000_000;
      const ledger = new PendingLedger(tmpDir);
      const created = ledger.upsert(
        {
          threadId: "thr_1",
          botId: "bot_1",
          title: "Confirm deployment target",
          status: "waiting",
          expiryPolicy: "none",
          remindCondition: "on_new_fact",
        },
        now,
      );

      const files = fs.readdirSync(tmpDir);
      expect(files).toContain(PENDING_LEDGER_FILENAME);
      expect(files.some((f) => f.endsWith(".tmp"))).toBe(false);

      const reopened = new PendingLedger(tmpDir);
      expect(reopened.get(created.id)).toEqual(created);
    });

    it("enforces single-nudge rule, fact deduplication, and silence invariance", () => {
      const now = 1_700_000_000_000;
      const ledger = new PendingLedger(tmpDir);
      const item = ledger.upsert(
        {
          threadId: "thr_1",
          botId: "bot_1",
          title: "Await schema approval",
          status: "waiting",
          expiryPolicy: "none",
          remindCondition: "on_new_fact",
        },
        now,
      );

      expect(ledger.evaluateNudge(item.id, { trigger: "new_fact", now })).toMatchObject({ nudge: true });
      ledger.markNudged(item.id, now + 1_000);
      expect(ledger.evaluateNudge(item.id, { trigger: "new_fact", now: now + 2_000 })).toEqual({
        nudge: false,
        reason: "already_nudged_no_new_fact",
      });

      // Record initial fact (new), mark nudged, then repeat same fact
      const firstFact = ledger.recordFact(item.id, "  v1   spec  ", now + 3_000);
      expect(firstFact?.isNew).toBe(true);
      expect(ledger.evaluateNudge(item.id, { trigger: "new_fact", now: now + 3_000 })).toMatchObject({ nudge: true });
      ledger.markNudged(item.id, now + 4_000);

      const sameFact = ledger.recordFact(item.id, "v1 spec", now + 5_000);
      expect(sameFact?.isNew).toBe(false);
      expect(ledger.evaluateNudge(item.id, { trigger: "new_fact", now: now + 5_000 })).toEqual({
        nudge: false,
        reason: "already_nudged_no_new_fact",
      });

      // Silence: advancing time with no new fact keeps status unchanged and nudgedOnce true
      const laterNow = now + 86_400_000;
      expect(ledger.evaluateNudge(item.id, { trigger: "new_fact", now: laterNow })).toEqual({
        nudge: false,
        reason: "already_nudged_no_new_fact",
      });
      const afterSilence = ledger.get(item.id)!;
      expect(afterSilence.status).toBe("waiting");
      expect(afterSilence.nudgedOnce).toBe(true);

      // Different fact resets nudgedOnce and allows nudge again
      const diffFact = ledger.recordFact(item.id, "v2 spec approved", laterNow + 1_000);
      expect(diffFact?.isNew).toBe(true);
      expect(ledger.evaluateNudge(item.id, { trigger: "new_fact", now: laterNow + 1_000 })).toMatchObject({
        nudge: true,
      });
    });

    it("sweeps expired ttl items and enforces checkpoint trigger & corrupt file recovery", () => {
      const now = 1_700_000_000_000;
      const ledger = new PendingLedger(tmpDir);

      const ttlItem = ledger.upsert(
        {
          threadId: "thr_1",
          botId: "bot_1",
          title: "Short-lived check",
          status: "open",
          expiryPolicy: "ttl",
          expiresAt: now - 1,
          remindCondition: "on_new_fact",
        },
        now - 10_000,
      );

      const checkpointItem = ledger.upsert(
        {
          threadId: "thr_1",
          botId: "bot_1",
          title: "Morning review",
          status: "open",
          expiryPolicy: "none",
          remindCondition: "checkpoint",
        },
        now,
      );

      expect(ledger.evaluateNudge(checkpointItem.id, { trigger: "new_fact", now })).toEqual({
        nudge: false,
        reason: "not_checkpoint",
      });
      expect(ledger.evaluateNudge(checkpointItem.id, { trigger: "checkpoint", now })).toMatchObject({
        nudge: true,
      });

      const expiredIds = ledger.sweepExpired(now);
      expect(expiredIds).toEqual([ttlItem.id]);
      expect(ledger.get(ttlItem.id)?.status).toBe("expired");
      expect(ledger.evaluateNudge(ttlItem.id, { trigger: "new_fact", now })).toEqual({
        nudge: false,
        reason: "terminal",
      });

      // Corrupt file recovery
      const corruptDir = fs.mkdtempSync(path.join(os.tmpdir(), "3pace-w5a-corrupt-"));
      try {
        fs.writeFileSync(path.join(corruptDir, PENDING_LEDGER_FILENAME), "{ not valid json", "utf8");
        const recovered = new PendingLedger(corruptDir);
        expect(recovered.list()).toEqual([]);
        const corruptFiles = fs.readdirSync(corruptDir).filter((f) => f.includes(".corrupt-"));
        expect(corruptFiles.length).toBe(1);
      } finally {
        fs.rmSync(corruptDir, { recursive: true, force: true });
      }
    });
  });

  describe("Interruption Classifier & Routing", () => {
    it("classifies status_query, retarget, and append_param deterministically", () => {
      for (const sample of ["进度怎么样了？", "how long?", "status"]) {
        expect(classifyUserInterruption(sample).kind).toBe("status_query");
      }
      for (const sample of ["算了，换成 PDF", "cancel that", "actually make it blue"]) {
        expect(classifyUserInterruption(sample).kind).toBe("retarget");
      }
      for (const sample of ["另外加上页码", "also add tests"]) {
        expect(classifyUserInterruption(sample).kind).toBe("append_param");
      }
    });

    it("routes append_param, status_query, and retarget during an active run and updates waiting ledger items", async () => {
      const { bot, threadId } = seedBot(store, "bot_route_1");
      const activeRun = createDeferred();

      // Keep a real turn open in the queue so getActiveBotTurnCount(bot.id) > 0
      enqueueBotTurn(store, bot.id, threadId, () => activeRun.promise);

      // Seed a waiting pending item that has already been nudged once
      const ledger = getPendingLedger(store.dataDir);
      const waitingItem = ledger.upsert({
        threadId,
        botId: bot.id,
        title: "Waiting on pagination preference",
        status: "waiting",
        expiryPolicy: "none",
        remindCondition: "on_new_fact",
        nudgedOnce: true,
      });
      expect(ledger.get(waitingItem.id)?.nudgedOnce).toBe(true);

      // 1. status_query: calls answerStatus once, does not call run, queue length unchanged
      const answerStatusSpy = vi.fn(async () => {});
      const statusRunSpy = vi.fn(async () => {});
      const queueLenBeforeStatus = getBotTurnQueueLength(bot.id);
      const statusRes = routeUserInterruption(store, {
        botId: bot.id,
        threadId,
        userMsg: makeUserMsg(threadId, "msg_status_1", "进度怎么样了？"),
        run: statusRunSpy,
        answerStatus: answerStatusSpy,
      });
      expect(statusRes.kind).toBe("status_query");
      await new Promise((r) => setTimeout(r, 10));
      expect(answerStatusSpy).toHaveBeenCalledTimes(1);
      expect(statusRunSpy).not.toHaveBeenCalled();
      expect(getBotTurnQueueLength(bot.id)).toBe(queueLenBeforeStatus);

      // 2. append_param: delivery === "delivered" → ackInterruptionApplied flips to "applied"
      const appendRunSpy = vi.fn(async () => {});
      const appendMsg = makeUserMsg(threadId, "msg_append_1", "另外加上页码");
      const appendRes = routeUserInterruption(store, {
        botId: bot.id,
        threadId,
        userMsg: appendMsg,
        run: appendRunSpy,
      });
      expect(appendRes.kind).toBe("append_param");
      expect(appendRes.delivery).toBe("delivered");
      expect(getInterruptionDeliveryState(appendMsg.id)).toBe("delivered");
      expect(ackInterruptionApplied(threadId, bot.id, appendMsg.id)).toBe(true);
      expect(getInterruptionDeliveryState(appendMsg.id)).toBe("applied");

      // Waiting ledger item had nudgedOnce reset by the new fact
      expect(ledger.get(waitingItem.id)?.nudgedOnce).toBe(false);

      // 3. retarget: returns cancelled and dispatches run spy once active run finishes
      const retargetRunSpy = vi.fn(async () => {});
      const retargetMsg = makeUserMsg(threadId, "msg_retarget_1", "算了，换成 PDF");
      const retargetRes = routeUserInterruption(store, {
        botId: bot.id,
        threadId,
        userMsg: retargetMsg,
        run: retargetRunSpy,
      });
      expect(retargetRes.kind).toBe("retarget");
      expect(retargetRes.cancelled).toBeDefined();
      expect(retargetRes.cancelled?.clearedQueued).toBe(1);

      // Release the original active run so the retarget turn drains and executes
      activeRun.resolve();
      await new Promise((r) => setTimeout(r, 20));
      expect(retargetRunSpy).toHaveBeenCalledTimes(1);
      expect(appendRunSpy).not.toHaveBeenCalled();
    });
  });

  describe("Immutable Static Prefix & Dynamic Tail", () => {
    it("produces byte-identical systemPrompt across different user prompts and timestamps", async () => {
      const { bot, threadId } = seedBot(store, "bot_prefix_1");
      const snap = store.getSnapshot();

      const ctx1 = buildSplitPromptContext(snap, threadId, bot, false, null, store, undefined, "hello");
      await new Promise((r) => setTimeout(r, 10));
      const ctx2 = buildSplitPromptContext(
        snap,
        threadId,
        bot,
        false,
        null,
        store,
        undefined,
        "算了，改成讨论模式 cancel",
      );

      expect(ctx1.systemPrompt).toBe(ctx2.systemPrompt);
      expect(hashStaticPromptPrefix(ctx1.systemPrompt)).toBe(hashStaticPromptPrefix(ctx2.systemPrompt));
      expect(ctx1.dynamicContext).not.toBe(ctx2.dynamicContext);
      expect(ctx1.systemPrompt).toBe(buildStaticPromptPrefix(snap, threadId, bot, false, store));
    });

    it("keeps Open Skill Toolbox sorted deterministically and places Pending Ledger strictly in dynamic tail", () => {
      const { bot, threadId } = seedBot(store, "bot_prefix_2");
      store.mutate("seed_unsorted_skills", (snap) => {
        const mkSkill = (id: string) => ({
          id,
          name: `Skill ${id}`,
          slug: id,
          description: `Description for ${id}`,
          contentMd: `# ${id}`,
          installed: true,
          version: "1.0.0",
          author: "test",
          source: "local",
          updatedAt: Date.now(),
        });
        snap.skills = [mkSkill("z"), mkSkill("a"), mkSkill("m")] as unknown as typeof snap.skills;
      });

      const snap = store.getSnapshot();
      const beforeLedger = buildSplitPromptContext(snap, threadId, bot, false, null, store, undefined, "hi");
      const hashBefore = hashStaticPromptPrefix(beforeLedger.systemPrompt);

      expect(beforeLedger.systemPrompt).toContain("[Open Skill Toolbox");
      const idxA = beforeLedger.systemPrompt.indexOf("(a / /a)");
      const idxM = beforeLedger.systemPrompt.indexOf("(m / /m)");
      const idxZ = beforeLedger.systemPrompt.indexOf("(z / /z)");
      expect(idxA).toBeGreaterThan(-1);
      expect(idxM).toBeGreaterThan(idxA);
      expect(idxZ).toBeGreaterThan(idxM);
      expect(beforeLedger.systemPrompt).not.toContain("[Current Turn Timestamp]");
      expect(beforeLedger.systemPrompt).not.toContain("[Pending Ledger]");

      // Add an open ledger item: dynamicContext ends with [Pending Ledger] and static prefix hash is unchanged
      const ledger = getPendingLedger(store.dataDir);
      ledger.upsert({
        threadId,
        botId: bot.id,
        title: "Verify release checklist",
        status: "open",
        expiryPolicy: "none",
        remindCondition: "on_new_fact",
      });

      const afterLedger = buildSplitPromptContext(snap, threadId, bot, false, null, store, undefined, "hi");
      expect(hashStaticPromptPrefix(afterLedger.systemPrompt)).toBe(hashBefore);
      expect(afterLedger.systemPrompt).not.toContain("[Pending Ledger]");

      const ledgerSectionIdx = afterLedger.dynamicContext.lastIndexOf("[Pending Ledger]");
      expect(ledgerSectionIdx).toBeGreaterThan(-1);
      expect(afterLedger.dynamicContext.slice(ledgerSectionIdx)).toContain("Verify release checklist");
    });

    it("P1-04: discuss mode keeps invariant restrictions in byte-identical static prefix and emits a single non-contradictory intent directive in dynamic tail", () => {
      const { bot, threadId } = seedBot(store, "bot_prefix_discuss");
      const snap = store.getSnapshot();

      const conceptualCtx = buildSplitPromptContext(
        snap,
        threadId,
        bot,
        false,
        null,
        store,
        undefined,
        "这个架构方案你怎么看？",
        { permissionMode: "discuss" },
      );
      const actionableCtx = buildSplitPromptContext(
        snap,
        threadId,
        bot,
        false,
        null,
        store,
        undefined,
        "帮我修复登录接口的报错并加上单测",
        { permissionMode: "discuss" },
      );

      // 1. Static prefix is 100% byte-identical across conceptual and actionable discuss turns
      expect(actionableCtx.systemPrompt).toBe(conceptualCtx.systemPrompt);
      expect(hashStaticPromptPrefix(actionableCtx.systemPrompt)).toBe(
        hashStaticPromptPrefix(conceptualCtx.systemPrompt),
      );

      // 2. Static prefix keeps invariant read-only discussion restrictions and NEVER contains contradictory propose_workflow directives
      expect(actionableCtx.systemPrompt).toContain("[Read-Only Turn Mode");
      expect(actionableCtx.systemPrompt).not.toContain("不要调用 `propose_workflow`");
      expect(actionableCtx.systemPrompt).not.toContain("严禁弹工作流卡片");
      expect(actionableCtx.systemPrompt).not.toContain("必须在本轮同时调用 `propose_workflow`");

      // 3. Actionable dev request emits ONLY the actionable workflow directive in dynamic tail (no contradiction)
      expect(actionableCtx.dynamicContext).toContain("必须在本轮同时调用 `propose_workflow`");
      expect(actionableCtx.dynamicContext).not.toContain("不要调用 `propose_workflow`");
      expect(actionableCtx.dynamicContext).not.toContain("严禁弹工作流卡片");
      expect(actionableCtx.dynamicContext.match(/【本轮讨论产出要求/g)?.length).toBe(1);

      // 4. Conceptual query emits ONLY the non-actionable directive in dynamic tail
      expect(conceptualCtx.dynamicContext).toContain("不要调用 `propose_workflow`");
      expect(conceptualCtx.dynamicContext).not.toContain("必须在本轮同时调用 `propose_workflow`");
      expect(conceptualCtx.dynamicContext.match(/【本轮讨论产出要求/g)?.length).toBe(1);
    });
  });
});
