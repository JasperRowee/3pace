import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { DEFAULT_TURN_POLICY, type KernelEvent } from "@3pace/kernel";
import type { InboxItem, Message, ThreadSummary } from "@3pace/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ThreePaceStore } from "../db.ts";
import {
  createKernelBridge,
  KERNEL_SSE_EVENT,
  KERNEL_TURNS_KV_KEY,
  type KernelBridge,
} from "../kernel-bridge.ts";

interface SseFrame {
  id: string;
  event: string;
  data: KernelEvent;
}

function parseSseFrames(raw: string): SseFrame[] {
  const frames: SseFrame[] = [];
  for (const block of raw.split("\n\n")) {
    const trimmed = block.trim();
    if (!trimmed) continue;
    let id = "";
    let event = "";
    let dataLine = "";
    for (const line of trimmed.split("\n")) {
      if (line.startsWith("id: ")) id = line.slice(4);
      else if (line.startsWith("event: ")) event = line.slice(7);
      else if (line.startsWith("data: ")) dataLine = line.slice(6);
    }
    if (dataLine) frames.push({ id, event, data: JSON.parse(dataLine) as KernelEvent });
  }
  return frames;
}

async function openSseReader(url: string, headers?: Record<string, string>) {
  const ac = new AbortController();
  const res = await fetch(url, { headers, signal: ac.signal });
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  async function readFrames(minCount: number): Promise<SseFrame[]> {
    while (parseSseFrames(buffer).length < minCount) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
    }
    return parseSseFrames(buffer);
  }

  return {
    readFrames,
    close: () => ac.abort(),
  };
}

describe("createKernelBridge (@3pace/server)", () => {
  let tmpDir: string;
  let store: ThreePaceStore;
  let bridge: KernelBridge;
  let server: http.Server;
  let baseUrl: string;

  const threadId = "thr_bridge_alpha";
  const inboxId = "inb_heavy_1";
  const heavyHtmlBody = `<div><h1>Deployment Alert</h1><p>${"full payload detail ".repeat(40)}</p></div>`;

  beforeEach(async () => {
    process.env.THREE_PACE_TEST_MODE = "1";
    process.env.THREE_PACE_DEMO_SEED = "0";
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "3pace-kernel-bridge-"));
    store = new ThreePaceStore(tmpDir);

    store.mutate("seed_kernel_bridge_fixture", (snap) => {
      const thread: ThreadSummary = {
        id: threadId,
        kind: "group",
        targetId: "grp_alpha",
        title: "Alpha Engineering",
        pinned: false,
        hidden: false,
        unreadCount: 0,
        lastMessagePreview: "Message 25",
        lastMessageAt: 1_000 + 25 * 100,
      };
      snap.threads.push(thread);

      const msgs: Message[] = Array.from({ length: 25 }, (_, idx) => {
        const n = idx + 1;
        return {
          id: `msg_${String(n).padStart(2, "0")}`,
          threadId,
          role: "user",
          senderUserId: "me",
          senderName: "Sen",
          kind: "text",
          text: `Message ${n}`,
          createdAt: 1_000 + n * 100,
        };
      });
      snap.messagesByThread[threadId] = msgs;

      const item: InboxItem = {
        id: inboxId,
        kind: "script_routine_alert",
        title: "Nightly Audit",
        body: heavyHtmlBody,
        fromNodeId: "local",
        fromName: "Audit Bot",
        status: "info",
        read: false,
        createdAt: 5_000,
      };
      snap.inbox = [item];
    });

    bridge = createKernelBridge(store, {
      busOptions: { capacity: 4, instanceId: "inst_bridge_test" },
      flushDelayMs: 5,
    });
    await bridge.ready;

    server = http.createServer((req, res) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      if (req.method === "GET" && url.pathname === "/api/events") {
        res.writeHead(200, {
          "Content-Type": "text/event-stream; charset=utf-8",
          "Cache-Control": "no-cache, no-transform",
          Connection: "keep-alive",
        });
        const detach = bridge.attachSse(req, res);
        req.on("close", detach);
        return;
      }
      if (bridge.handleKernelRoute(req, res, url)) return;
      res.writeHead(404, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: false, error: "passthrough" }));
    });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const addr = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  afterEach(async () => {
    bridge.dispose();
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    bridge.kernel.roomLock.reset();
    store.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("serves /api/snapshot/lite with stripped bodies, threadStats, and live kernel state", async () => {
    const turn = bridge.kernel.turnStore.create({
      id: "turn_live_1",
      threadId,
      botId: "bot_simon",
      kind: "chat",
      policy: DEFAULT_TURN_POLICY,
      initiatorId: "me",
    });
    bridge.kernel.turnStore.transition(turn.id, "running");

    const res = await fetch(`${baseUrl}/api/snapshot/lite`);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");

    const body = (await res.json()) as {
      lite: boolean;
      messagesByThread: Record<string, unknown[]>;
      threadStats: Record<string, { messageCount: number; lastMessageId: string; lastMessagePreview: string }>;
      inbox: Array<{ id: string; body: string; bodyOmitted: boolean; preview: string }>;
      kernel: {
        cursor: string;
        live: { busyBotIds: string[]; hotThreadIds: string[] };
        activeTurns: Array<{ id: string; state: string }>;
      };
    };

    expect(body.lite).toBe(true);
    expect(body.messagesByThread).toEqual({});
    expect(body.threadStats[threadId]).toMatchObject({
      messageCount: 25,
      lastMessageId: "msg_25",
      lastMessagePreview: "Message 25",
    });

    const liteInbox = body.inbox.find((x) => x.id === inboxId)!;
    expect(liteInbox.body).toBe("");
    expect(liteInbox.bodyOmitted).toBe(true);
    expect(liteInbox.preview.startsWith("Deployment Alert full payload detail")).toBe(true);

    expect(body.kernel.cursor).toBe(bridge.cursor());
    expect(body.kernel.live.busyBotIds).toEqual(["bot_simon"]);
    expect(body.kernel.live.hotThreadIds).toEqual([threadId]);
    expect(body.kernel.activeTurns).toEqual([expect.objectContaining({ id: "turn_live_1", state: "running" })]);

    // Non-GET requests are not claimed by handleKernelRoute
    const postRes = await fetch(`${baseUrl}/api/snapshot/lite`, { method: "POST" });
    expect(postRes.status).toBe(404);
  });

  it("paginates /api/threads/:id/messages?limit=10 across non-overlapping cursors and validates ids", async () => {
    type PageBody = {
      ok: boolean;
      threadId: string;
      count: number;
      messages: Message[];
      hasMore: boolean;
      nextBefore: string | null;
      limit: number;
    };

    const r1 = await fetch(`${baseUrl}/api/threads/${threadId}/messages?limit=10`);
    expect(r1.status).toBe(200);
    const p1 = (await r1.json()) as PageBody;
    expect(p1).toMatchObject({ ok: true, threadId, count: 10, hasMore: true, nextBefore: "msg_16", limit: 10 });
    expect(p1.messages.map((m) => m.id)).toEqual([
      "msg_16", "msg_17", "msg_18", "msg_19", "msg_20",
      "msg_21", "msg_22", "msg_23", "msg_24", "msg_25",
    ]);

    const r2 = await fetch(`${baseUrl}/api/threads/${threadId}/messages?limit=10&before=${p1.nextBefore!}`);
    const p2 = (await r2.json()) as PageBody;
    expect(p2).toMatchObject({ ok: true, count: 10, hasMore: true, nextBefore: "msg_06", limit: 10 });

    const r3 = await fetch(`${baseUrl}/api/threads/${threadId}/messages?limit=10&before=${p2.nextBefore!}`);
    const p3 = (await r3.json()) as PageBody;
    expect(p3).toMatchObject({ ok: true, count: 5, hasMore: false, nextBefore: null, limit: 10 });

    const combinedIds = [...p3.messages, ...p2.messages, ...p1.messages].map((m) => m.id);
    expect(combinedIds).toEqual(Array.from({ length: 25 }, (_, i) => `msg_${String(i + 1).padStart(2, "0")}`));

    // Unknown thread -> 404; bad URI encoding -> 400; unpaginated request -> declined (404 passthrough)
    expect((await fetch(`${baseUrl}/api/threads/thr_missing/messages?limit=10`)).status).toBe(404);
    expect((await fetch(`${baseUrl}/api/threads/%E0%A4%A/messages?limit=10`)).status).toBe(400);
    expect((await fetch(`${baseUrl}/api/threads/${threadId}/messages`)).status).toBe(404);
  });

  it("hydrates full /api/inbox/:id bodies on demand and handles missing/malformed ids", async () => {
    const res = await fetch(`${baseUrl}/api/inbox/${inboxId}`);
    expect(res.status).toBe(200);
    const payload = (await res.json()) as { ok: boolean; item: InboxItem };
    expect(payload.ok).toBe(true);
    expect(payload.item.id).toBe(inboxId);
    expect(payload.item.body).toBe(heavyHtmlBody);

    const missing = await fetch(`${baseUrl}/api/inbox/inb_does_not_exist`);
    expect(missing.status).toBe(404);
    expect(await missing.json()).toEqual({ ok: false, error: "inbox_not_found" });

    const bad = await fetch(`${baseUrl}/api/inbox/%E0%A4%A`);
    expect(bad.status).toBe(400);
    expect(await bad.json()).toEqual({ ok: false, error: "bad_id" });
  });

  it("streams SSE attachSse exact replay, live events, restart resync, and overflow resync", async () => {
    // Startup reconcile emitted seq=1 (resync:restart)
    const bootCursor = bridge.cursor();
    expect(bootCursor).toBe("inst_bridge_test:1");

    bridge.kernel.bus.publish({ type: "message.appended", threadId, messageId: "msg_26" }); // seq 2
    bridge.kernel.bus.publish({ type: "message.appended", threadId, messageId: "msg_27" }); // seq 3

    // 1. Exact replay via Last-Event-ID + live push without duplicate delivery
    const replayClient = await openSseReader(`${baseUrl}/api/events`, { "Last-Event-ID": bootCursor });
    try {
      const replayed = await replayClient.readFrames(2);
      expect(replayed.map((f) => ({ id: f.id, event: f.event, seq: f.data.seq }))).toEqual([
        { id: "inst_bridge_test:2", event: KERNEL_SSE_EVENT, seq: 2 },
        { id: "inst_bridge_test:3", event: KERNEL_SSE_EVENT, seq: 3 },
      ]);

      bridge.kernel.bus.publish({ type: "message.appended", threadId, messageId: "msg_28" }); // seq 4
      const withLive = await replayClient.readFrames(3);
      expect(withLive[2]).toMatchObject({
        id: "inst_bridge_test:4",
        event: KERNEL_SSE_EVENT,
        data: { type: "message.appended", messageId: "msg_28", seq: 4 },
      });
    } finally {
      replayClient.close();
    }

    // 2. Foreign instance / future cursor -> resync(reason: "restart")
    const restartClient = await openSseReader(`${baseUrl}/api/events`, {
      "Last-Event-ID": "old_instance_id:2",
    });
    try {
      const [frame] = await restartClient.readFrames(1);
      expect(frame).toMatchObject({
        id: "inst_bridge_test:4",
        event: KERNEL_SSE_EVENT,
        data: { type: "resync", reason: "restart", seq: 4 },
      });
    } finally {
      restartClient.close();
    }

    // 3. Evict seq 2 out of capacity=4 ring (seqs 3..6 kept, oldestSeq=3) -> cursor at seq 1 gets resync(reason: "overflow")
    bridge.kernel.bus.publish({ type: "message.appended", threadId, messageId: "msg_29" }); // seq 5
    bridge.kernel.bus.publish({ type: "message.appended", threadId, messageId: "msg_30" }); // seq 6

    const overflowClient = await openSseReader(
      `${baseUrl}/api/events?kernelSince=${encodeURIComponent(bootCursor)}`,
    );
    try {
      const [frame] = await overflowClient.readFrames(1);
      expect(frame).toMatchObject({
        id: "inst_bridge_test:6",
        event: KERNEL_SSE_EVENT,
        data: { type: "resync", reason: "overflow", seq: 6 },
      });
    } finally {
      overflowClient.close();
    }
  });

  it("persists active turns to SQLite KV on dispose and reconciles them as interrupted on next bridge boot", async () => {
    const running = bridge.kernel.turnStore.create({
      id: "turn_kv_persist",
      threadId,
      botId: "bot_simon",
      kind: "chat",
      policy: DEFAULT_TURN_POLICY,
      initiatorId: "me",
      sessionId: "sess_resume_1",
    });
    bridge.kernel.turnStore.transition(running.id, "running");
    bridge.dispose();

    const saved = store.getKv<Array<{ id: string; state: string }>>(KERNEL_TURNS_KV_KEY);
    expect(saved).toEqual([expect.objectContaining({ id: "turn_kv_persist", state: "running" })]);

    const rebooted = createKernelBridge(store, { flushDelayMs: 5 });
    try {
      const report = await rebooted.ready;
      expect(report?.interrupted.map((t) => t.id)).toEqual(["turn_kv_persist"]);
      expect(report?.resumable.map((t) => t.id)).toEqual(["turn_kv_persist"]);
      expect(rebooted.kernel.turnStore.get("turn_kv_persist")?.state).toBe("interrupted");
    } finally {
      rebooted.dispose();
    }
  });
});
