import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Duplex } from "node:stream";
import { afterEach, describe, expect, it } from "vitest";
import { LearningLoop, SessionRecallIndex } from "@3pace/kernel";
import { ThreePaceStore } from "../db.ts";
import {
  KERNEL_LEARNING_KV_KEY,
  createKernelBridge,
} from "../kernel-bridge.ts";
import {
  KERNEL_RECALL_DB_FILENAME,
  createKernelRecallFtsAdapter,
} from "../kernel-recall-fts.ts";
import { finalizeCompletedBotTurn } from "../chat/turn-queue.ts";
import { buildDynamicTurnContext } from "../ai/prompt-context.ts";
import {
  MAX_VOICE_FRAME_BYTES,
  VoiceStreamSession,
  createVoiceTranscriberAdapter,
  encodePcm16ToWav,
  type VoiceTranscriberAdapter,
} from "../runtime/voice-stream.ts";
import type { RemoteAccessConfig } from "../runtime/remote-access.ts";
import {
  MAX_CONCURRENT_VOICE_SESSIONS,
  VOICE_STREAM_PATH,
  disposeAllVoiceStreamSessions,
  handleVoiceStreamRoute,
  handleVoiceStreamUpgrade,
  isAllowedVoiceWsOrigin,
  setVoiceStreamAdapterFactoryForTest,
} from "../routes/voice.ts";

const tempDirs: string[] = [];

function makeMockReq(opts: {
  url?: string;
  headers?: Record<string, string>;
  remoteAddress?: string;
} = {}): http.IncomingMessage {
  return {
    url: opts.url ?? VOICE_STREAM_PATH,
    headers: opts.headers ?? {},
    socket: { remoteAddress: opts.remoteAddress ?? "127.0.0.1" },
  } as unknown as http.IncomingMessage;
}

function makeTestRemoteConfig(pairToken = "test-pair-token-xyz"): RemoteAccessConfig {
  return {
    enabled: true,
    mode: "tailscale",
    pairToken,
    requireLanAuth: true,
    lanAccessEnabled: true,
    remoteControlEnabled: false,
    pairedDevices: [],
    revokedDeviceIds: [],
  } as unknown as RemoteAccessConfig;
}

function makeMockSocket() {
  const written: Buffer[] = [];
  const sock = new Duplex({
    read() {},
    write(chunk, _enc, cb) {
      written.push(Buffer.isBuffer(chunk) ? Buffer.from(chunk) : Buffer.from(String(chunk)));
      cb();
    },
  });
  return { sock, written };
}

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function seedBotAndGroup(store: ThreePaceStore) {
  const botId = "bot_w1c_1";
  const dmThreadId = "th_dm_w1c_1";
  const groupId = "grp_w1c_1";
  const groupThreadId = "th_grp_w1c_1";
  const projectId = "proj_w1c_1";
  const now = Date.now();
  store.mutate("seed_w1c_entities", (draft) => {
    draft.bots.push({
      id: botId,
      name: "Nova",
      role: "Engineer",
      title: "Engineer",
      engine: "claude",
      model: "claude-sonnet-4-5",
      dmThreadId,
      status: "online",
      busy: false,
      turnPhase: "idle",
      createdAt: now,
    } as unknown as (typeof draft.bots)[number]);
    draft.threads.push(
      {
        id: dmThreadId,
        kind: "dm",
        title: "Nova",
        targetId: botId,
        projectId,
        updatedAt: now,
        unreadCount: 0,
      } as unknown as (typeof draft.threads)[number],
      {
        id: groupThreadId,
        kind: "group",
        title: "W1C Room",
        targetId: groupId,
        projectId,
        updatedAt: now,
        unreadCount: 0,
      } as unknown as (typeof draft.threads)[number],
    );
    draft.groups.push({
      id: groupId,
      name: "W1C Room",
      threadId: groupThreadId,
      projectId,
      memberBotIds: [botId],
      createdAt: now,
    } as unknown as (typeof draft.groups)[number]);
  });
  return { botId, dmThreadId, groupId, groupThreadId, projectId };
}

function makeMaskedClientFrame(opcode: number, payload: Buffer): Buffer {
  const mask = crypto.randomBytes(4);
  const len = payload.byteLength;
  let header: Buffer;
  if (len < 126) {
    header = Buffer.allocUnsafe(2);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 0x80 | len;
  } else {
    header = Buffer.allocUnsafe(4);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 0x80 | 126;
    header.writeUInt16BE(len, 2);
  }
  const masked = Buffer.allocUnsafe(len);
  for (let i = 0; i < len; i++) {
    masked[i] = payload[i]! ^ mask[i & 3]!;
  }
  return Buffer.concat([header, mask, masked]);
}

function parseServerTextFrames(raw: Buffer): string[] {
  const sep = Buffer.from("\r\n\r\n");
  const idx = raw.indexOf(sep);
  let buf = idx >= 0 ? raw.subarray(idx + 4) : raw;
  const out: string[] = [];
  while (buf.byteLength >= 2) {
    const opcode = buf[0]! & 0x0f;
    let len = buf[1]! & 0x7f;
    let offset = 2;
    if (len === 126) {
      if (buf.byteLength < 4) break;
      len = buf.readUInt16BE(2);
      offset = 4;
    } else if (len === 127) {
      if (buf.byteLength < 10) break;
      len = Number(buf.readBigUInt64BE(2));
      offset = 10;
    }
    if (buf.byteLength < offset + len) break;
    const payload = buf.subarray(offset, offset + len);
    buf = buf.subarray(offset + len);
    if (opcode === 0x1) {
      out.push(payload.toString("utf8"));
    }
  }
  return out;
}

afterEach(() => {
  setVoiceStreamAdapterFactoryForTest(null);
  disposeAllVoiceStreamSessions();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // ignore cleanup errors
    }
  }
});

describe("Track 1C: LearningLoop skill proposals, persistence & turn-queue hook", () => {
  it("produces skill_draft only when confidence >= threshold and recurrences >= 3, protects user-origin skills, and respects mode=off", () => {
    const now = 1_750_000_000_000;
    const loop = new LearningLoop({ mode: "auto", now: () => now, confidenceThreshold: 0.7, minSkillOccurrences: 3 });

    // Low confidence even after 3 turns -> no skill_draft
    for (let i = 0; i < 3; i++) {
      const res = loop.observeTurn({
        userText: "以后用 bun 打包",
        replyText: "好的",
        toolSteps: 0,
        retries: 0,
        topicKey: "low-conf-topic",
        confidence: 0.5,
      });
      expect(res.skillDraft).toBeNull();
    }

    // High confidence: turns 1 & 2 -> no skill_draft; turn 3 -> applied skill_draft
    const r1 = loop.observeTurn({
      userText: "以后统一用 pnpm 运行测试",
      replyText: "已记住",
      toolSteps: 1,
      retries: 0,
      topicKey: "use-pnpm-tests",
      confidence: 0.85,
    });
    expect(r1.recurrenceCount).toBe(1);
    expect(r1.skillDraft).toBeNull();

    const r2 = loop.observeTurn({
      userText: "以后统一用 pnpm 运行测试",
      replyText: "已记住",
      toolSteps: 1,
      retries: 0,
      topicKey: "use-pnpm-tests",
      confidence: 0.85,
    });
    expect(r2.recurrenceCount).toBe(2);
    expect(r2.skillDraft).toBeNull();

    const r3 = loop.observeTurn({
      userText: "以后统一用 pnpm 运行测试",
      replyText: "已记住",
      toolSteps: 1,
      retries: 0,
      topicKey: "use-pnpm-tests",
      confidence: 0.85,
    });
    expect(r3.recurrenceCount).toBe(3);
    expect(r3.skillDraft?.outcome).toBe("applied");
    expect(r3.skillDraft?.entry?.kind).toBe("skill_draft");
    expect(r3.skillDraft?.entry?.status).toBe("active");

    // User-origin skill_draft must NEVER be overwritten -> pending_approval
    const protectedLoop = new LearningLoop({
      mode: "auto",
      now: () => now,
      entries: [
        {
          id: "user_skill_1",
          kind: "skill_draft",
          topicKey: "deploy-checklist",
          scope: "ops",
          status: "active",
          body: "User authored deploy steps",
          origin: "user",
          createdAt: now - 1000,
          updatedAt: now - 1000,
          lastUsedAt: now - 1000,
          revision: 1,
        },
      ],
    });
    let lastObs;
    for (let i = 0; i < 3; i++) {
      lastObs = protectedLoop.observeTurn({
        userText: "以后发布前先跑 smoke test",
        replyText: "收到",
        toolSteps: 3,
        retries: 0,
        topicKey: "deploy-checklist",
        confidence: 0.9,
      });
    }
    expect(lastObs?.skillDraft?.outcome).toBe("pending_approval");
    expect(lastObs?.skillDraft?.entry?.status).toBe("pending_approval");
    const userSkill = protectedLoop.entries.find((e) => e.id === "user_skill_1");
    expect(userSkill?.status).toBe("active");
    expect(userSkill?.body).toBe("User authored deploy steps");

    // mode: "off" is a complete no-op
    const offLoop = new LearningLoop({ mode: "off", now: () => now });
    const offRes = offLoop.observeTurn({
      userText: "以后都用 strict mode",
      replyText: "好的",
      toolSteps: 5,
      retries: 1,
      userCorrected: true,
    });
    expect(offRes.outcome).toBe("skipped");
    expect(offLoop.entries).toHaveLength(0);
    expect(offLoop.pending).toHaveLength(0);
  });

  it("finalizes turn, persists learningLoop to kernel_learning_v1 KV, and rehydrates on new bridge", async () => {
    const dir = makeTempDir("w1c-learning-");
    const store = new ThreePaceStore(dir);
    try {
      const bridge1 = createKernelBridge(store, {
        learningLoop: { mode: "auto" },
        learningPersistDebounceMs: 10,
      });

      const { botId, dmThreadId: threadId } = seedBotAndGroup(store);
      const snap = store.getSnapshot();
      const bot = snap.bots.find((b) => b.id === botId)!;

      const userMsgId = "msg_u_learn_1";
      const botMsgId = "msg_b_learn_1";
      store.mutate("seed_learn_turn", (draft) => {
        draft.messagesByThread[threadId] = [
          ...(draft.messagesByThread[threadId] ?? []),
          {
            id: userMsgId,
            threadId,
            kind: "text",
            role: "user",
            senderName: "Sen",
            text: "以后提交前记住先运行 pnpm typecheck",
            createdAt: Date.now() - 1000,
          },
          {
            id: botMsgId,
            threadId,
            kind: "text",
            role: "bot",
            senderBotId: bot.id,
            senderName: bot.name,
            text: "好的，已记住每次提交前先运行 pnpm typecheck。",
            createdAt: Date.now(),
          },
        ];
      });

      const res = finalizeCompletedBotTurn(store, {
        threadId,
        botId: bot.id,
        botMessageId: botMsgId,
      });
      expect(res.removed).toBe(false);
      expect(bridge1.learningLoop.entries.length).toBeGreaterThanOrEqual(1);

      // Flush and verify KV persistence + rehydration
      bridge1.flushLearning();
      const saved = store.getKv<{ entries?: unknown[] }>(KERNEL_LEARNING_KV_KEY);
      expect(Array.isArray(saved?.entries)).toBe(true);
      expect(saved!.entries!.length).toBeGreaterThanOrEqual(1);
      bridge1.dispose();

      // Rehydrate into a fresh bridge
      const bridge2 = createKernelBridge(store);
      expect(bridge2.learningLoop.entries.length).toBe(saved!.entries!.length);
      expect(bridge2.learningLoop.entries[0]?.body).toContain("pnpm typecheck");
      bridge2.dispose();
    } finally {
      store.close();
    }
  });
});

describe("Track 1C: FTS5 SessionRecall adapter & prompt-context injection", () => {
  it("indexes into separate kernel-recall.sqlite (FTS5 unicode61), supports CJK + English, and degrades cleanly when unavailable", async () => {
    const dir = makeTempDir("w1c-fts-");
    const adapter = createKernelRecallFtsAdapter({ dataDir: dir });
    expect(adapter.isAvailable()).toBe(true);
    expect(fs.existsSync(path.join(dir, KERNEL_RECALL_DB_FILENAME))).toBe(true);

    const recall = new SessionRecallIndex({ adapter });
    recall.upsert({
      id: "doc_1",
      threadId: "th_group_1",
      projectId: "proj_1",
      scope: "project",
      title: "部署指南",
      content: "发布前需要检查数据库迁移脚本和健康检查接口",
      updatedAt: 1000,
    });
    recall.upsert({
      id: "doc_2",
      threadId: "th_dm_secret",
      projectId: "proj_1",
      scope: "private",
      title: "私密笔记",
      content: "数据库迁移脚本的私密密码 token-xyz",
      updatedAt: 2000,
    });

    const cjkHits = await recall.search({
      query: "数据库迁移",
      threadId: "th_group_1",
      projectId: "proj_1",
      allowPrivate: false,
    });
    expect(cjkHits.map((h) => h.doc.id)).toEqual(["doc_1"]);

    const syncHits = recall.searchSync({
      query: "迁移脚本",
      threadId: "th_group_1",
      projectId: "proj_1",
      allowPrivate: false,
    });
    expect(syncHits.map((h) => h.doc.id)).toEqual(["doc_1"]);
    adapter.close();

    // Unavailable FTS5 degrades to empty result and logs once
    const logs: string[] = [];
    const degraded = createKernelRecallFtsAdapter({
      dataDir: dir,
      forceUnavailable: true,
      log: (m) => logs.push(m),
    });
    expect(degraded.isAvailable()).toBe(false);
    expect(await degraded.search('"test"', 5, new Set(["doc_1"]))).toEqual([]);
    expect(degraded.searchSync('"test"', 5, new Set(["doc_1"]))).toEqual([]);
    expect(logs).toHaveLength(1);
    degraded.close();
  });

  it("buildDynamicTurnContext injects <=5 rules (<=600 chars) and <=4 recall hits (<=800 chars) without leaking private/cross-thread docs", () => {
    const dir = makeTempDir("w1c-prompt-");
    const store = new ThreePaceStore(dir);
    try {
      const now = Date.now();
      const entries = Array.from({ length: 8 }, (_, idx) => ({
        id: `rule_${idx}`,
        kind: "memory_patch" as const,
        topicKey: `topic-${idx}`,
        scope: "backend" as const,
        status: "active" as const,
        body: `Rule ${idx}: ${"x".repeat(140)}`,
        origin: "self" as const,
        createdAt: now - idx * 100,
        updatedAt: now - idx * 100,
        lastUsedAt: now - idx * 100,
        revision: 1,
      }));
      const bridge = createKernelBridge(store, {
        learningLoop: { mode: "auto", entries },
      });

      const { botId, groupThreadId: targetThreadId, projectId: targetProjectId } = seedBotAndGroup(store);
      const updatedSnap = store.getSnapshot();
      const bot = updatedSnap.bots.find((b) => b.id === botId)!;

      // Index 6 project docs + 1 private doc from another thread + 1 group doc from another thread
      for (let i = 0; i < 6; i++) {
        bridge.sessionRecall.upsert({
          id: `proj_doc_${i}`,
          threadId: "",
          projectId: targetProjectId,
          scope: "project",
          title: `Architecture Doc ${i}`,
          content: `caching strategy details ${i} ${"z".repeat(220)}`,
          updatedAt: now - i * 10,
        });
      }
      bridge.sessionRecall.upsert({
        id: "private_leak_doc",
        threadId: "other_dm_thread",
        projectId: targetProjectId,
        scope: "private",
        title: "Private Secret",
        content: "caching strategy SUPER_SECRET_PRIVATE_LEAK",
        updatedAt: now + 5000,
      });
      bridge.sessionRecall.upsert({
        id: "other_group_doc",
        threadId: "other_group_thread",
        projectId: targetProjectId,
        scope: "group",
        title: "Other Group",
        content: "caching strategy OTHER_GROUP_LEAK",
        updatedAt: now + 5000,
      });

      const dynamicCtx = buildDynamicTurnContext(updatedSnap, targetThreadId, bot, true, null, {
        includeHistory: false,
        userPrompt: "Tell me about caching strategy",
        store,
      });

      // Verify Active Learning Rules section: <= 5 lines, body <= 600 chars
      const rulesMatch = /\[Active Learning Rules\]\n([\s\S]*?)(?:\n\n\[|$)/.exec(dynamicCtx);
      expect(rulesMatch).not.toBeNull();
      const rulesBody = rulesMatch![1]!;
      expect(rulesBody.length).toBeLessThanOrEqual(600);
      expect(rulesBody.split("\n").length).toBeLessThanOrEqual(5);

      // Verify Relevant Session Recall section: <= 4 lines, body <= 800 chars, no leaks
      const recallMatch = /\[Relevant Session Recall\]\n([\s\S]*?)(?:\n\n\[|$)/.exec(dynamicCtx);
      expect(recallMatch).not.toBeNull();
      const recallBody = recallMatch![1]!;
      expect(recallBody.length).toBeLessThanOrEqual(800);
      expect(recallBody.split("\n").length).toBeLessThanOrEqual(4);
      expect(recallBody).not.toContain("SUPER_SECRET_PRIVATE_LEAK");
      expect(recallBody).not.toContain("OTHER_GROUP_LEAK");

      bridge.dispose();
    } finally {
      store.close();
    }
  });

  it("hydrates SessionRecall from persisted snapshot at startup and preserves persistent FTS5 index across dispose/restart", () => {
    const dir = makeTempDir("w1c-recall-hydrate-");
    const store = new ThreePaceStore(dir);
    try {
      const { botId, groupThreadId, projectId } = seedBotAndGroup(store);
      const now = Date.now();
      store.mutate("seed_historical_msgs", (draft) => {
        draft.messagesByThread[groupThreadId] = [
          {
            id: "msg_hist_1",
            threadId: groupThreadId,
            kind: "text",
            role: "user",
            senderName: "Sen",
            text: "历史架构决策：支付服务统一采用幂等键防重放",
            createdAt: now - 5000,
          },
        ];
      });

      // Bridge 1 starts up and must immediately hydrate historical messages WITHOUT calling GET /api/kernel/recall
      const bridge1 = createKernelBridge(store);
      const immediateHits = bridge1.sessionRecall.searchSync({
        query: "幂等键防重放",
        threadId: groupThreadId,
        projectId,
        allowPrivate: false,
      });
      expect(immediateHits.map((h) => h.doc.id)).toContain(`msg:${groupThreadId}:msg_hist_1`);

      const snap = store.getSnapshot();
      const bot = snap.bots.find((b) => b.id === botId)!;
      const dynamicCtx = buildDynamicTurnContext(snap, groupThreadId, bot, true, null, {
        includeHistory: false,
        userPrompt: "支付服务的幂等键防重放怎么做的",
        store,
      });
      expect(dynamicCtx).toContain("[Relevant Session Recall]");
      expect(dynamicCtx).toContain("幂等键防重放");

      // Shutdown bridge1: must close FTS5 handle cleanly WITHOUT wiping persistent recall_fts rows
      bridge1.dispose();

      const ftsDbPath = path.join(dir, KERNEL_RECALL_DB_FILENAME);
      expect(fs.existsSync(ftsDbPath)).toBe(true);
      const verifyDb = new DatabaseSync(ftsDbPath);
      try {
        const row = verifyDb.prepare("SELECT COUNT(*) AS cnt FROM recall_fts").get() as { cnt: number };
        expect(row.cnt).toBeGreaterThanOrEqual(1);
      } finally {
        verifyDb.close();
      }

      // Bridge 2 restarts on the same store: historical messages are immediately recallable again
      const bridge2 = createKernelBridge(store);
      const afterRestartHits = bridge2.sessionRecall.searchSync({
        query: "幂等键防重放",
        threadId: groupThreadId,
        projectId,
        allowPrivate: false,
      });
      expect(afterRestartHits.map((h) => h.doc.id)).toContain(`msg:${groupThreadId}:msg_hist_1`);
      bridge2.dispose();
    } finally {
      store.close();
    }
  });
});

describe("Track 1C: Pipecat VoiceStream HTTP & WebSocket routes", () => {
  it("encodes PCM16 to WAV and adapts transcribeAudio cleanly", async () => {
    const pcm = new Int16Array([0, 1000, -1000, 16000]);
    const wav = encodePcm16ToWav(pcm, 16000);
    expect(wav.toString("ascii", 0, 4)).toBe("RIFF");
    expect(wav.toString("ascii", 8, 12)).toBe("WAVE");
    expect(wav.byteLength).toBe(44 + pcm.length * 2);

    let capturedMime = "";
    const adapter = createVoiceTranscriberAdapter(async (input) => {
      capturedMime = input.mimeType ?? "";
      return { ok: true, text: "hello voice" };
    });
    const ctrl = new AbortController();
    const out = await adapter.transcribeFinal(pcm, 16000, ctrl.signal);
    expect(capturedMime).toBe("audio/wav");
    expect(out).toBe("hello voice");
  });

  it("handles POST /api/voice/stream chunks and returns VAD + transcript events", async () => {
    const dir = makeTempDir("w1c-voice-http-");
    const store = new ThreePaceStore(dir);
    try {
      const mockAdapter: VoiceTranscriberAdapter = {
        async transcribePartial() {
          return "你好";
        },
        async transcribeFinal() {
          return "你好世界";
        },
      };

      const loud = new Int16Array(640).fill(12000); // 40ms @ 16kHz
      const silent = new Int16Array(1600).fill(0); // 100ms @ 16kHz
      const toB64 = (arr: Int16Array) => Buffer.from(arr.buffer, arr.byteOffset, arr.byteLength).toString("base64");

      const loopbackReq = makeMockReq({
        url: VOICE_STREAM_PATH,
        headers: { origin: "http://127.0.0.1:19300" },
        remoteAddress: "127.0.0.1",
      });

      const allEvents: Array<Record<string, unknown>> = [];
      let ts = 0;
      for (let i = 0; i < 3; i++) {
        const res = await handleVoiceStreamRoute(
          "POST",
          VOICE_STREAM_PATH,
          {
            sessionId: "sess_http_1",
            pcm16Base64: toB64(loud),
            sampleRate: 16000,
            timestampMs: ts,
            minSpeechMs: 40,
            silenceEndpointMs: 100,
            partialIntervalMs: 40,
          },
          { store, adapter: mockAdapter, req: loopbackReq },
        );
        ts += 40;
        expect(res?.handled).toBe(true);
        expect(res?.status).toBe(200);
        allEvents.push(...((res?.payload as { events: Array<Record<string, unknown>> }).events ?? []));
      }

      const endRes = await handleVoiceStreamRoute(
        "POST",
        VOICE_STREAM_PATH,
        {
          sessionId: "sess_http_1",
          pcm16Base64: toB64(silent),
          sampleRate: 16000,
          timestampMs: ts,
        },
        { store, adapter: mockAdapter, req: loopbackReq },
      );
      allEvents.push(...((endRes?.payload as { events: Array<Record<string, unknown>> }).events ?? []));

      expect(allEvents.some((e) => e.type === "vad" && e.state === "speech")).toBe(true);
      expect(allEvents.some((e) => e.type === "final_transcript" && e.text === "你好世界")).toBe(true);

      const closeRes = await handleVoiceStreamRoute(
        "POST",
        VOICE_STREAM_PATH,
        { sessionId: "sess_http_1", action: "close" },
        { store, adapter: mockAdapter, req: loopbackReq },
      );
      expect(closeRes?.status).toBe(200);
    } finally {
      store.close();
    }
  });

  it("enforces strict Origin + loopback/bearer auth on BOTH POST and WS /api/voice/stream", async () => {
    expect(isAllowedVoiceWsOrigin("http://localhost:19300")).toBe(true);
    expect(isAllowedVoiceWsOrigin("http://127.0.0.1:5173")).toBe(true);
    expect(isAllowedVoiceWsOrigin("threepace-app://localhost")).toBe(true);
    expect(isAllowedVoiceWsOrigin("https://localhost:19300")).toBe(false);
    expect(isAllowedVoiceWsOrigin("https://evil.example.com")).toBe(false);
    expect(isAllowedVoiceWsOrigin("null")).toBe(false);
    // Absent origin: allowed ONLY for direct loopback, rejected for remote/unknown
    expect(isAllowedVoiceWsOrigin(undefined, { remoteAddress: "127.0.0.1" })).toBe(true);
    expect(isAllowedVoiceWsOrigin(undefined, { remoteAddress: "192.168.1.50" })).toBe(false);
    expect(isAllowedVoiceWsOrigin(undefined, { remoteAddress: "127.0.0.1", viaProxy: true })).toBe(false);
    expect(isAllowedVoiceWsOrigin(undefined)).toBe(false);

    const dir = makeTempDir("w1c-voice-auth-");
    const store = new ThreePaceStore(dir);
    const remoteCfg = makeTestRemoteConfig("pair-secret-123");
    const mockAdapter: VoiceTranscriberAdapter = {
      async transcribePartial() { return "p"; },
      async transcribeFinal() { return "f"; },
    };
    const loudB64 = Buffer.from(new Int16Array(160).fill(10000).buffer).toString("base64");

    try {
      // POST: disallowed Origin -> 403
      const badOriginPost = await handleVoiceStreamRoute(
        "POST",
        VOICE_STREAM_PATH,
        { sessionId: "s_auth_1", pcm16Base64: loudB64 },
        {
          store,
          adapter: mockAdapter,
          remoteAccessConfig: remoteCfg,
          req: makeMockReq({ headers: { origin: "https://evil.example.com" }, remoteAddress: "127.0.0.1" }),
        },
      );
      expect(badOriginPost?.status).toBe(403);

      // POST: absent Origin from non-loopback -> 403
      const noOriginRemotePost = await handleVoiceStreamRoute(
        "POST",
        VOICE_STREAM_PATH,
        { sessionId: "s_auth_2", pcm16Base64: loudB64 },
        {
          store,
          adapter: mockAdapter,
          remoteAccessConfig: remoteCfg,
          req: makeMockReq({ headers: {}, remoteAddress: "192.168.1.25" }),
        },
      );
      expect(noOriginRemotePost?.status).toBe(403);

      // POST: non-loopback with allowed Origin but NO bearer token -> 401
      const noAuthRemotePost = await handleVoiceStreamRoute(
        "POST",
        VOICE_STREAM_PATH,
        { sessionId: "s_auth_3", pcm16Base64: loudB64 },
        {
          store,
          adapter: mockAdapter,
          remoteAccessConfig: remoteCfg,
          req: makeMockReq({ headers: { origin: "threepace-app://localhost" }, remoteAddress: "100.64.0.10" }),
        },
      );
      expect(noAuthRemotePost?.status).toBe(401);

      // POST: loopback with proxy header and NO bearer token -> 401
      const proxiedPost = await handleVoiceStreamRoute(
        "POST",
        VOICE_STREAM_PATH,
        { sessionId: "s_auth_4", pcm16Base64: loudB64 },
        {
          store,
          adapter: mockAdapter,
          remoteAccessConfig: remoteCfg,
          req: makeMockReq({
            headers: { origin: "threepace-app://localhost", "x-forwarded-for": "203.0.113.5" },
            remoteAddress: "127.0.0.1",
          }),
        },
      );
      expect(proxiedPost?.status).toBe(401);

      // POST: non-loopback with allowed Origin + valid Bearer token -> 200
      const authedRemotePost = await handleVoiceStreamRoute(
        "POST",
        VOICE_STREAM_PATH,
        { sessionId: "s_auth_5", pcm16Base64: loudB64 },
        {
          store,
          adapter: mockAdapter,
          remoteAccessConfig: remoteCfg,
          req: makeMockReq({
            headers: {
              origin: "threepace-app://localhost",
              authorization: "Bearer pair-secret-123",
            },
            remoteAddress: "100.64.0.10",
          }),
        },
      );
      expect(authedRemotePost?.status).toBe(200);

      // WS: absent Origin from non-loopback -> 403
      const { sock: s1, written: w1 } = makeMockSocket();
      handleVoiceStreamUpgrade(
        makeMockReq({
          url: `${VOICE_STREAM_PATH}?sampleRate=16000`,
          headers: { upgrade: "websocket", "sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==" },
          remoteAddress: "10.0.0.9",
        }),
        s1,
        Buffer.alloc(0),
        { remoteAccessConfig: remoteCfg },
      );
      expect(Buffer.concat(w1).toString("utf8")).toContain("403 Forbidden");

      // WS: non-loopback with allowed Origin but NO bearer token -> 401
      const { sock: s2, written: w2 } = makeMockSocket();
      handleVoiceStreamUpgrade(
        makeMockReq({
          url: `${VOICE_STREAM_PATH}?sampleRate=16000`,
          headers: {
            upgrade: "websocket",
            "sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==",
            origin: "threepace-app://localhost",
          },
          remoteAddress: "100.64.0.10",
        }),
        s2,
        Buffer.alloc(0),
        { remoteAccessConfig: remoteCfg },
      );
      expect(Buffer.concat(w2).toString("utf8")).toContain("401 Unauthorized");

      // WS: non-loopback with allowed Origin + valid Bearer token -> 101
      const { sock: s3, written: w3 } = makeMockSocket();
      handleVoiceStreamUpgrade(
        makeMockReq({
          url: `${VOICE_STREAM_PATH}?sampleRate=16000`,
          headers: {
            upgrade: "websocket",
            "sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==",
            origin: "threepace-app://localhost",
            authorization: "Bearer pair-secret-123",
          },
          remoteAddress: "100.64.0.10",
        }),
        s3,
        Buffer.alloc(0),
        { remoteAccessConfig: remoteCfg },
      );
      expect(Buffer.concat(w3).toString("utf8")).toContain("101 Switching Protocols");
      s3.emit("close");
    } finally {
      store.close();
    }
  });

  it("enforces sample rate allowlist, frame/utterance byte caps, max concurrent sessions, and single in-flight transcription", async () => {
    const dir = makeTempDir("w1c-voice-bounds-");
    const store = new ThreePaceStore(dir);
    const loopbackReq = makeMockReq({ headers: { origin: "http://127.0.0.1:19300" }, remoteAddress: "127.0.0.1" });
    const mockAdapter: VoiceTranscriberAdapter = {
      async transcribePartial() { return "p"; },
      async transcribeFinal() { return "f"; },
    };

    try {
      // 1. Sample rate allowlist: invalid rate rejected with 400 on POST and WS, throws in VoiceStreamSession
      expect(() => new VoiceStreamSession({ adapter: mockAdapter, sampleRate: 12345 })).toThrow();
      const badSrPost = await handleVoiceStreamRoute(
        "POST",
        VOICE_STREAM_PATH,
        { sessionId: "sr_bad", sampleRate: 12345, pcm16: [100, 200] },
        { store, adapter: mockAdapter, req: loopbackReq },
      );
      expect(badSrPost?.status).toBe(400);

      const { sock: badSrSock, written: badSrWritten } = makeMockSocket();
      handleVoiceStreamUpgrade(
        makeMockReq({
          url: `${VOICE_STREAM_PATH}?sampleRate=96000`,
          headers: {
            upgrade: "websocket",
            "sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==",
            origin: "http://localhost:19300",
          },
          remoteAddress: "127.0.0.1",
        }),
        badSrSock,
        Buffer.alloc(0),
      );
      expect(Buffer.concat(badSrWritten).toString("utf8")).toContain("400 Bad Request");

      // 2. Oversized frame (>256 KB) rejected with 413 on POST
      const oversized = Buffer.alloc(MAX_VOICE_FRAME_BYTES + 2).toString("base64");
      const bigFramePost = await handleVoiceStreamRoute(
        "POST",
        VOICE_STREAM_PATH,
        { sessionId: "big_frame_sess", sampleRate: 16000, pcm16Base64: oversized },
        { store, adapter: mockAdapter, req: loopbackReq },
      );
      expect(bigFramePost?.status).toBe(413);

      // 3. Max concurrent sessions (8): 9th session rejected with 429 on POST and WS
      disposeAllVoiceStreamSessions();
      const smallB64 = Buffer.from(new Int16Array(160).fill(500).buffer).toString("base64");
      for (let i = 0; i < MAX_CONCURRENT_VOICE_SESSIONS; i++) {
        const okRes = await handleVoiceStreamRoute(
          "POST",
          VOICE_STREAM_PATH,
          { sessionId: `cap_sess_${i}`, sampleRate: 16000, pcm16Base64: smallB64 },
          { store, adapter: mockAdapter, req: loopbackReq },
        );
        expect(okRes?.status).toBe(200);
      }
      const overflowPost = await handleVoiceStreamRoute(
        "POST",
        VOICE_STREAM_PATH,
        { sessionId: "cap_sess_overflow", sampleRate: 16000, pcm16Base64: smallB64 },
        { store, adapter: mockAdapter, req: loopbackReq },
      );
      expect(overflowPost?.status).toBe(429);

      const { sock: capSock, written: capWritten } = makeMockSocket();
      handleVoiceStreamUpgrade(
        makeMockReq({
          url: `${VOICE_STREAM_PATH}?sampleRate=16000`,
          headers: {
            upgrade: "websocket",
            "sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==",
            origin: "http://localhost:19300",
          },
          remoteAddress: "127.0.0.1",
        }),
        capSock,
        Buffer.alloc(0),
      );
      expect(Buffer.concat(capWritten).toString("utf8")).toContain("429 Too Many Requests");
      disposeAllVoiceStreamSessions();

      // 4. Utterance byte cap + single in-flight transcription per session
      let activeFinal = 0;
      let maxActiveFinal = 0;
      let partialStartedDuringFinal = 0;
      let finalCount = 0;
      const queuedAdapter: VoiceTranscriberAdapter = {
        async transcribePartial(_pcm16, _sr, signal) {
          if (activeFinal > 0) partialStartedDuringFinal += 1;
          await new Promise<void>((resolve) => {
            const t = setTimeout(resolve, 15);
            signal.addEventListener("abort", () => { clearTimeout(t); resolve(); }, { once: true });
          });
          return "partial";
        },
        async transcribeFinal(pcm16) {
          activeFinal += 1;
          maxActiveFinal = Math.max(maxActiveFinal, activeFinal);
          expect(pcm16.byteLength).toBeLessThanOrEqual(4096);
          await new Promise((r) => setTimeout(r, 20));
          activeFinal -= 1;
          finalCount += 1;
          return `final_${finalCount}`;
        },
      };

      const boundedSession = new VoiceStreamSession({
        adapter: queuedAdapter,
        sampleRate: 16000,
        minSpeechMs: 20,
        silenceEndpointMs: 60,
        partialIntervalMs: 20,
        maxUtteranceBytes: 4096,
      });
      const finals: string[] = [];
      boundedSession.on("event", (ev) => {
        if (ev.type === "final_transcript") finals.push(ev.text);
      });

      const loudChunk = new Int16Array(640).fill(14000); // 1280 bytes, 40ms
      for (let i = 0; i < 8; i++) {
        boundedSession.pushFrame({ pcm16: loudChunk, sampleRate: 16000, timestampMs: i * 40 });
      }
      await boundedSession.flush(400);
      expect(maxActiveFinal).toBe(1);
      expect(partialStartedDuringFinal).toBe(0);
      expect(finals.length).toBeGreaterThanOrEqual(1);
      boundedSession.dispose();
    } finally {
      store.close();
    }
  });

  it("validates WS upgrade origins, flushes final utterance with flush_ack before close, and handles interrupt", async () => {
    // 1. Disallowed origin gets 403
    const { sock: badSock, written: badChunks } = makeMockSocket();
    const badReq = makeMockReq({
      url: `${VOICE_STREAM_PATH}?sampleRate=16000`,
      headers: {
        upgrade: "websocket",
        "sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==",
        origin: "https://evil.example.com",
      },
      remoteAddress: "127.0.0.1",
    });
    expect(handleVoiceStreamUpgrade(badReq, badSock, Buffer.alloc(0))).toBe(true);
    const badResp = Buffer.concat(badChunks).toString("utf8");
    expect(badResp).toContain("403 Forbidden");

    // 2. Allowed origin completes 101 handshake, flushes active speech utterance on `flush` control frame,
    // emits final_transcript BEFORE flush_ack, and handles interrupt JSON
    setVoiceStreamAdapterFactoryForTest(() => ({
      async transcribePartial() {
        return "stream partial";
      },
      async transcribeFinal() {
        await new Promise((r) => setTimeout(r, 15));
        return "stream final flushed";
      },
    }));

    const { sock: goodSock, written } = makeMockSocket();

    const goodReq = makeMockReq({
      url: `${VOICE_STREAM_PATH}?sampleRate=16000&minSpeechMs=40&silenceEndpointMs=500&partialIntervalMs=40`,
      headers: {
        upgrade: "websocket",
        "sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==",
        origin: "threepace-app://localhost",
      },
      remoteAddress: "127.0.0.1",
    });

    expect(handleVoiceStreamUpgrade(goodReq, goodSock, Buffer.alloc(0))).toBe(true);

    // Emit binary PCM16 loud frames (40ms each) without trailing silence so speech stays open
    const loudPcm = new Int16Array(640).fill(12000);
    const loudBuf = Buffer.from(loudPcm.buffer, loudPcm.byteOffset, loudPcm.byteLength);
    goodSock.emit("data", makeMaskedClientFrame(0x2, loudBuf));
    goodSock.emit("data", makeMaskedClientFrame(0x2, loudBuf));

    // Send flush control frame (simulating user clicking stop dictation)
    goodSock.emit("data", makeMaskedClientFrame(0x1, Buffer.from(JSON.stringify({ type: "flush" }), "utf8")));
    await new Promise((r) => setTimeout(r, 50));

    // Send interrupt control message
    goodSock.emit("data", makeMaskedClientFrame(0x1, Buffer.from(JSON.stringify({ type: "interrupt" }), "utf8")));
    await new Promise<void>((r) => setImmediate(r));

    const combined = Buffer.concat(written);
    expect(combined.toString("utf8", 0, 64)).toContain("101 Switching Protocols");
    const jsonFrames = parseServerTextFrames(combined).map(
      (s) => JSON.parse(s) as { type: string; state?: string; text?: string; ok?: boolean },
    );
    expect(jsonFrames.some((e) => e.type === "vad" && e.state === "speech")).toBe(true);
    const finalIdx = jsonFrames.findIndex(
      (e) => e.type === "final_transcript" && e.text === "stream final flushed",
    );
    const ackIdx = jsonFrames.findIndex((e) => e.type === "flush_ack" && e.ok === true);
    expect(finalIdx).toBeGreaterThanOrEqual(0);
    expect(ackIdx).toBeGreaterThan(finalIdx);
    expect(jsonFrames.some((e) => e.type === "barge_in")).toBe(true);

    goodSock.emit("close");
  });
});
