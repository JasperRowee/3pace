import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { postThreadMessage } from "./chat-engine.ts";
import { ThreePaceStore } from "./db.ts";
import { type RunningThreePaceServer, startThreePaceServer } from "./index.ts";

const serversToClose: RunningThreePaceServer[] = [];
const dirsToClean: string[] = [];
let prevDemoSeed: string | undefined;
let prevTestMode: string | undefined;

beforeEach(() => {
  prevDemoSeed = process.env.THREE_PACE_DEMO_SEED;
  prevTestMode = process.env.THREE_PACE_TEST_MODE;
  process.env.THREE_PACE_DEMO_SEED = "1";
  process.env.THREE_PACE_TEST_MODE = "1";
});

afterEach(async () => {
  if (prevDemoSeed === undefined) delete process.env.THREE_PACE_DEMO_SEED;
  else process.env.THREE_PACE_DEMO_SEED = prevDemoSeed;
  if (prevTestMode === undefined) delete process.env.THREE_PACE_TEST_MODE;
  else process.env.THREE_PACE_TEST_MODE = prevTestMode;
  while (serversToClose.length > 0) {
    const srv = serversToClose.pop()!;
    await srv.close();
  }
  while (dirsToClean.length > 0) {
    const dir = dirsToClean.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "3pace-v028-reliability-"));
  dirsToClean.push(dir);
  return dir;
}

describe("v0.2.8 reliability upgrades", () => {
  it("deduplicates identical user messages posted within 3 seconds without re-triggering AI", () => {
    const dataDir = makeTempDir();
    const store = new ThreePaceStore(dataDir);
    const snap = store.getSnapshot();
    const dmThread = snap.threads.find((t) => t.kind === "bot_dm") ?? snap.threads[0]!;
    const initialUserCount = (snap.messagesByThread[dmThread.id] ?? []).filter((m) => m.role === "user").length;

    const first = postThreadMessage(store, dmThread.id, { text: "hello reliability guard" });
    expect(first.ok).toBe(true);
    expect("deduplicated" in first && first.deduplicated).toBeFalsy();

    const afterFirstSnap = store.getSnapshot();
    const afterFirstTotal = (afterFirstSnap.messagesByThread[dmThread.id] ?? []).length;

    const second = postThreadMessage(store, dmThread.id, { text: "  hello reliability guard  " });
    expect(second.ok).toBe(true);
    expect("deduplicated" in second && second.deduplicated).toBe(true);
    expect(second.message.id).toBe(first.message.id);
    if ("userMessage" in second) {
      expect(second.userMessage.id).toBe(first.message.id);
    }
    if ("dispatchedBotIds" in second) {
      expect(second.dispatchedBotIds).toEqual([]);
    }
    expect(second.botMessages).toEqual([]);

    const afterSecondSnap = store.getSnapshot();
    const afterSecondMsgs = afterSecondSnap.messagesByThread[dmThread.id] ?? [];
    const finalUserCount = afterSecondMsgs.filter((m) => m.role === "user").length;
    expect(finalUserCount).toBe(initialUserCount + 1);
    expect(afterSecondMsgs.length).toBe(afterFirstTotal);
  });

  it("deduplicates retries sharing the same clientMsgId over HTTP and stores clientMsgId on the user message", async () => {
    const dataDir = makeTempDir();
    const srv = await startThreePaceServer({ port: 0, host: "127.0.0.1", dataDir });
    serversToClose.push(srv);

    const bootRes = await fetch(`${srv.baseUrl}/api/bootstrap`);
    const boot = (await bootRes.json()) as {
      threads: Array<{ id: string; kind: string }>;
      messagesByThread: Record<string, Array<{ id: string; role: string; clientMsgId?: string }>>;
    };
    const thread = boot.threads.find((t) => t.kind === "bot_dm") ?? boot.threads[0]!;
    const initialUserCount = (boot.messagesByThread[thread.id] ?? []).filter((m) => m.role === "user").length;

    const clientMsgId = "client-retry-idempotency-001";
    const res1 = await fetch(`${srv.baseUrl}/api/threads/${encodeURIComponent(thread.id)}/messages`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "idempotent payload", clientMsgId }),
    });
    expect(res1.status).toBe(200);
    const body1 = (await res1.json()) as {
      ok: boolean;
      deduplicated?: boolean;
      message: { id: string; clientMsgId?: string };
    };
    expect(body1.ok).toBe(true);
    expect(body1.deduplicated).toBeUndefined();
    expect(body1.message.clientMsgId).toBe(clientMsgId);

    // Retry with same clientMsgId (even if text differs slightly or network retried later)
    const res2 = await fetch(`${srv.baseUrl}/api/threads/${encodeURIComponent(thread.id)}/messages`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "idempotent payload retry", clientMsgId: `  ${clientMsgId}  ` }),
    });
    expect(res2.status).toBe(200);
    const body2 = (await res2.json()) as {
      ok: boolean;
      deduplicated?: boolean;
      message: { id: string; clientMsgId?: string };
      userMessage?: { id: string; clientMsgId?: string };
      dispatchedBotIds?: string[];
    };
    expect(body2.ok).toBe(true);
    expect(body2.deduplicated).toBe(true);
    expect(body2.message.id).toBe(body1.message.id);
    expect(body2.userMessage?.id).toBe(body1.message.id);
    expect(body2.dispatchedBotIds).toEqual([]);

    const afterRes = await fetch(`${srv.baseUrl}/api/bootstrap`);
    const afterBoot = (await afterRes.json()) as {
      messagesByThread: Record<string, Array<{ id: string; role: string; clientMsgId?: string }>>;
    };
    const userMsgs = (afterBoot.messagesByThread[thread.id] ?? []).filter((m) => m.role === "user");
    expect(userMsgs.length).toBe(initialUserCount + 1);
  });

  it("does not deduplicate messages with the same text when attachment IDs differ", () => {
    const dataDir = makeTempDir();
    const store = new ThreePaceStore(dataDir);
    const snap = store.getSnapshot();
    const dmThread = snap.threads.find((t) => t.kind === "bot_dm") ?? snap.threads[0]!;
    const initialUserCount = (snap.messagesByThread[dmThread.id] ?? []).filter((m) => m.role === "user").length;

    const first = postThreadMessage(store, dmThread.id, {
      text: "see attached",
      attachments: [
        { id: "att_1", name: "a.png", mimeType: "image/png", sizeBytes: 100, kind: "image", url: "/a.png" },
      ],
    });
    const second = postThreadMessage(store, dmThread.id, {
      text: "see attached",
      attachments: [
        { id: "att_2", name: "b.png", mimeType: "image/png", sizeBytes: 100, kind: "image", url: "/b.png" },
      ],
    });
    expect("deduplicated" in first && first.deduplicated).toBeFalsy();
    expect("deduplicated" in second && second.deduplicated).toBeFalsy();
    expect(second.message.id).not.toBe(first.message.id);

    const userMsgs = (store.getSnapshot().messagesByThread[dmThread.id] ?? []).filter((m) => m.role === "user");
    expect(userMsgs.length).toBe(initialUserCount + 2);
  });
});
