import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Bot, Message } from "@3pace/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { isThreadAiRunActive, startThreadAiRun } from "../ai/runner.ts";
import { StoreClosedError, ThreePaceStore } from "../db.ts";

/**
 * Track 0 round 5 #1: a full `pnpm test` reported an uncaught `database is not open` — a runner callback
 * wrote to a store that the test had already closed. Closing a store must cancel the runs bound to it, and
 * late stream / status / completion events must not write to (or throw from) the closed database.
 */
let dir = "";
let store: ThreePaceStore;
const unhandled: unknown[] = [];
const onUnhandled = (reason: unknown) => unhandled.push(reason);

beforeEach(() => {
  process.env.THREE_PACE_TEST_MODE = "1";
  process.env.THREE_PACE_DEMO_SEED = "0";
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "tp-runner-close-"));
  store = new ThreePaceStore(dir);
  unhandled.length = 0;
  process.on("unhandledRejection", onUnhandled);
});
afterEach(() => {
  process.off("unhandledRejection", onUnhandled);
  if (!store.isClosed) store.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

function seedBot(): Bot {
  const bot = {
    id: "bot_close",
    name: "Closer",
    ownerId: "user_me",
    engine: "claude",
    model: "claude-opus-4-6",
    memoryGeneral: "",
    memoryOwnerPrivate: "",
    systemPrompt: "",
    callPolicy: {
      allowedCallers: ["*"],
      allowChatAndRead: true,
      allowDocAndSheetWrite: true,
      allowShellExecution: false,
      allowMiniAppWrite: false,
      allowBrowserControl: false,
      exposeOwnerPrivateMemoryInGroups: false,
    },
    skillIds: [],
    busy: false,
    turnPhase: "idle",
    currentActivity: null,
    dmThreadId: "thr_dm_bot_close",
    createdAt: Date.now(),
  } as unknown as Bot;
  store.mutate("seed_close", (snap) => {
    snap.bots.push(bot);
    snap.threads.push({
      id: bot.dmThreadId,
      kind: "bot_dm",
      targetId: bot.id,
      title: bot.name,
      pinned: false,
      hidden: false,
      unreadCount: 0,
      lastMessagePreview: "",
      lastMessageAt: Date.now(),
    } as never);
    snap.messagesByThread[bot.dmThreadId] = [];
  });
  return bot;
}

const userMsg = (threadId: string): Message => ({
  id: "msg_close_1",
  threadId,
  role: "user",
  senderName: "Sen",
  kind: "text",
  text: "长任务",
  createdAt: Date.now(),
});

const tick = (ms = 30) => new Promise((r) => setTimeout(r, ms));

describe("closing a store with a live AI run", () => {
  it("cancels the run and ignores late stream / status / completion events without touching the closed DB", async () => {
    const bot = seedBot();
    let signal: AbortSignal | null = null;
    let onDelta: ((d: string) => void) | null = null;
    let finish: ((text: string) => void) | null = null;
    startThreadAiRun(store, {
      threadId: bot.dmThreadId,
      bot,
      userMsg: userMsg(bot.dmThreadId),
      isGroup: false,
      // The engine keeps streaming after the store is gone: it ignores abort and finishes on its own.
      customRunner: (ctx) =>
        new Promise<string>((resolve) => {
          signal = ctx.signal;
          onDelta = ctx.onDelta;
          finish = resolve;
        }),
    });
    await tick();
    expect(signal).not.toBeNull();
    onDelta!("第一段");
    expect(isThreadAiRunActive(bot.dmThreadId, bot.id)).toBe(true);

    store.close();
    expect(store.isClosed).toBe(true);
    // the run bound to this store was cancelled as part of close()
    expect(signal!.aborted).toBe(true);
    expect(isThreadAiRunActive(bot.dmThreadId, bot.id)).toBe(false);

    // late stream chunk + late status throttle timer + late completion
    expect(() => onDelta!("迟到的流片段")).not.toThrow();
    await tick(400);
    finish!("迟到的完整输出");
    await tick(100);
    expect(unhandled).toEqual([]);
  });

  it("an explicit write to a closed store fails with a typed StoreClosedError", () => {
    store.close();
    expect(() => store.mutate("late", () => undefined)).toThrow(StoreClosedError);
  });
});
