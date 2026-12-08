import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  appendBotDebugLog,
  getLocalBotRuntimeDebug,
  sanitizeDebugLine,
} from "../ai/runner.ts";
import { ThreePaceStore } from "../db.ts";
import { P2pSyncCoordinator } from "../p2p/sync.ts";

const tempDirs: string[] = [];

function makeStore(): ThreePaceStore {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "3pace-remote-debug-test-"));
  tempDirs.push(dir);
  return new ThreePaceStore(dir);
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const d = tempDirs.pop()!;
    try {
      fs.rmSync(d, { recursive: true, force: true });
    } catch {
      // ignore cleanup error
    }
  }
});

describe("remote-debug", () => {
  it("sanitizeDebugLine strips ANSI codes, trims to 400 chars, and redacts secrets", () => {
    const raw =
      "\x1b[32mINFO\x1b[0m Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.secret " +
      "key=sk-proj-abcdef1234567890 google=AIzaSyD1234567890abcdef " +
      "gh=ghp_1234567890abcdef1234 token=mySecretTok password=superpass api_key=abc12345";
    const clean = sanitizeDebugLine(raw);

    expect(clean).not.toContain("\x1b");
    expect(clean).toContain("INFO");
    expect(clean).toContain("Bearer [REDACTED]");
    expect(clean).not.toContain("eyJhbGciOiJIUzI1NiJ9");
    expect(clean).toContain("sk-proj-[REDACTED]");
    expect(clean).not.toContain("abcdef1234567890");
    expect(clean).toContain("AIza[REDACTED]");
    expect(clean).not.toContain("SyD1234567890abcdef");
    expect(clean).not.toContain("ghp_1234567890");
    expect(clean).toContain("token=[REDACTED]");
    expect(clean).not.toContain("mySecretTok");
    expect(clean).toContain("password=[REDACTED]");
    expect(clean).not.toContain("superpass");
    expect(clean).toContain("api_key=[REDACTED]");
    expect(clean).not.toContain("abc12345");

    const longLine = "A".repeat(500);
    expect(sanitizeDebugLine(longLine).length).toBeLessThanOrEqual(400);
  });

  it("handleIncomingRemoteDebugRuntime enforces allowlist (403) and returns runtime snapshot (200) when allowed", () => {
    const store = makeStore();
    const sync = new P2pSyncCoordinator(store);
    const friendNodeId = "iroh://friend-node-allowlist-test-001";
    const friendId = "friend_alice";

    store.mutate("seed_friend_and_bot", (snap) => {
      snap.friends.push({
        id: friendId,
        name: "Alice",
        irohNodeId: friendNodeId,
        status: "online",
        dmThreadId: "dm_friend_alice",
        addedAt: Date.now(),
      });
      snap.bots.push({
        id: "bot_local_debug_1",
        name: "CoderBot",
        title: "Engineer",
        ownerId: snap.me.id,
        ownerName: snap.me.name,
        ownerDeviceName: snap.me.deviceName,
        engine: "codex",
        model: "gpt-5",
        systemPrompt: "",
        dmThreadId: "dm_bot_local_debug_1",
        busy: false,
        turnPhase: "idle",
      } as (typeof snap.bots)[number]);
      snap.me.remoteDebugAllowedFriendIds = [];
    });

    const localBot = store.getSnapshot().bots.find((b) => !b.isRemoteFriendBot)!;
    expect(localBot).toBeTruthy();

    appendBotDebugLog(localBot.id, "[turn:start] model=gpt-5 token=topsecret999");

    // 1. Not in allowlist -> 403 REMOTE_DEBUG_NOT_ALLOWED
    const denied = sync.handleIncomingRemoteDebugRuntime(
      { botId: localBot.id, botName: localBot.name },
      friendNodeId,
    );
    expect(denied.ok).toBe(false);
    expect(denied.status).toBe(403);
    expect(denied.code).toBe("REMOTE_DEBUG_NOT_ALLOWED");
    expect(denied.error).toContain("远程调试权限");

    // 2. Grant permission -> 200 with runtime snapshot
    store.mutate("grant_remote_debug", (snap) => {
      snap.me.remoteDebugAllowedFriendIds = [friendId];
    });

    const allowed = sync.handleIncomingRemoteDebugRuntime(
      { botId: localBot.id, botName: localBot.name },
      friendNodeId,
    );
    expect(allowed.ok).toBe(true);
    expect(allowed.status).toBe(200);
    expect(allowed.runtime).toBeDefined();
    expect(allowed.runtime!.botId).toBe(localBot.id);
    expect(allowed.runtime!.botName).toBe(localBot.name);
    expect(allowed.runtime!.recentTerminalLines.some((l) => l.includes("token=[REDACTED]"))).toBe(true);
    expect(allowed.runtime!.recentTerminalLines.some((l) => l.includes("topsecret999"))).toBe(false);
  });

  it("handleIncomingRemoteDebugStop enforces allowlist and stops a busy bot cleanly", () => {
    const store = makeStore();
    const sync = new P2pSyncCoordinator(store);
    const friendNodeId = "iroh://friend-node-stop-test-002";
    const friendId = "friend_bob";

    store.mutate("seed_friend_for_stop", (snap) => {
      snap.friends.push({
        id: friendId,
        name: "Bob",
        irohNodeId: friendNodeId,
        status: "online",
        dmThreadId: "dm_friend_bob",
        addedAt: Date.now(),
      });
      snap.bots.push({
        id: "bot_local_debug_2",
        name: "RunnerBot",
        title: "Engineer",
        ownerId: snap.me.id,
        ownerName: snap.me.name,
        ownerDeviceName: snap.me.deviceName,
        engine: "claude",
        model: "claude-sonnet-4-5",
        systemPrompt: "",
        dmThreadId: "dm_bot_local_debug_2",
        busy: false,
        turnPhase: "idle",
      } as (typeof snap.bots)[number]);
      snap.me.remoteDebugAllowedFriendIds = [];
    });

    const localBot = store.getSnapshot().bots.find((b) => !b.isRemoteFriendBot)!;
    store.mutate("mark_bot_busy", (snap) => {
      const b = snap.bots.find((item) => item.id === localBot.id);
      if (b) {
        b.busy = true;
        b.turnPhase = "thinking";
        b.currentActivity = "执行长时间任务";
      }
    });

    // 1. Denied when not allowed
    const denied = sync.handleIncomingRemoteDebugStop(
      { botId: localBot.id },
      friendNodeId,
    );
    expect(denied.ok).toBe(false);
    expect(denied.status).toBe(403);
    expect(denied.code).toBe("REMOTE_DEBUG_NOT_ALLOWED");
    expect(store.getSnapshot().bots.find((b) => b.id === localBot.id)?.busy).toBe(true);

    // 2. Allowed -> stops cleanly & resets to idle
    store.mutate("grant_bob", (snap) => {
      snap.me.remoteDebugAllowedFriendIds = [friendId];
    });

    const stoppedRes = sync.handleIncomingRemoteDebugStop(
      { botId: localBot.id },
      friendNodeId,
    );
    expect(stoppedRes.ok).toBe(true);
    expect(stoppedRes.status).toBe(200);
    expect(stoppedRes.stopped).toBe(true);
    expect(stoppedRes.botId).toBe(localBot.id);

    const afterBot = store.getSnapshot().bots.find((b) => b.id === localBot.id)!;
    expect(afterBot.busy).toBe(false);
    expect(afterBot.turnPhase).toBe("idle");

    const runtimeAfter = getLocalBotRuntimeDebug(store, localBot.id)!;
    expect(runtimeAfter.busy).toBe(false);
    expect(
      runtimeAfter.recentTerminalLines.some((l) => l.includes("收到授权好友远程停止指令")),
    ).toBe(true);
  });
});
