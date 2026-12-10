import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Bot, EditorSelectionCapsule, Message } from "@3pace/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type RunningThreePaceServer, startThreePaceServer } from "../index.ts";

/**
 * Astra rework round 2 · #5: a multi-file AI request carries EVERY structured capsule through the chat message
 * chain (POST /api/threads/:id/messages → stored user message → SSE / snapshot), not only the first one.
 */
let dataDir: string;
let srv: RunningThreePaceServer;

beforeEach(async () => {
  process.env.THREE_PACE_TEST_MODE = "1";
  process.env.THREE_PACE_DEMO_SEED = "0";
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "tp-fc-capsules-"));
  srv = await startThreePaceServer({ port: 0, host: "127.0.0.1", dataDir });
});

afterEach(async () => {
  await srv.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

const cap = (i: number, over: Partial<EditorSelectionCapsule> = {}): EditorSelectionCapsule => ({
  v: 1,
  editorKind: "file",
  targetId: `doc_cap_${i}`,
  source: "doc",
  title: `文件 ${i}`,
  baseVersionId: `ver_${i}`,
  anchor: { kind: "file", relativePath: `合同/文件 ${i}` },
  excerpt: "",
  label: `文件 ${i}`,
  ...over,
});

async function botThread(): Promise<string> {
  const res = await fetch(`${srv.baseUrl}/api/bots`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: "审计 Bot", title: "Audit", engine: "claude", model: "claude-sonnet-4-5" }),
  });
  return ((await res.json()) as { bot: Bot }).bot.dmThreadId;
}

async function postMessage(threadId: string, body: Record<string, unknown>) {
  const res = await fetch(`${srv.baseUrl}/api/threads/${encodeURIComponent(threadId)}/messages`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ text: "请交叉审计", ...body }),
  });
  expect(res.ok).toBe(true);
  const stored = srv.store.getSnapshot().messagesByThread[threadId]!.filter((m) => m.role === "user");
  return stored[stored.length - 1] as Message & { contextCapsules?: EditorSelectionCapsule[] | null };
}

describe("file-center · multi-file capsules reach the receiving end", () => {
  it("stores every capsule with its target id and base version id", async () => {
    const threadId = await botThread();
    const local = cap(3, { source: "local", targetId: "/Users/me/合同/附件.xlsx", baseVersionId: null, anchor: { kind: "file", relativePath: "合同/附件.xlsx" } });
    const capsules = [cap(1), cap(2), local];
    const msg = await postMessage(threadId, {
      contextCapsule: { targetKind: "doc", targetId: "doc_cap_1", title: "文件 1", selectionLabel: "文件 1" },
      contextCapsules: capsules,
    });
    expect(msg.contextCapsule?.targetId).toBe("doc_cap_1");
    expect(msg.contextCapsules?.map((c) => [c.targetId, c.baseVersionId])).toEqual([
      ["doc_cap_1", "ver_1"],
      ["doc_cap_2", "ver_2"],
      ["/Users/me/合同/附件.xlsx", null],
    ]);
  });

  it("drops malformed entries, caps the count and trims excerpts", async () => {
    const threadId = await botThread();
    const many = Array.from({ length: 80 }, (_, i) => cap(i));
    const msg = await postMessage(threadId, {
      contextCapsules: [
        { v: 2, targetId: "x" },
        "junk",
        cap(900, { source: "evil" as never }),
        cap(901, { excerpt: "字".repeat(10_000) }),
        ...many,
      ],
    });
    expect(msg.contextCapsules?.[0]?.targetId).toBe("doc_cap_901");
    expect(msg.contextCapsules?.[0]?.excerpt.length).toBe(4000);
    expect(msg.contextCapsules?.length).toBe(50);
    expect(msg.contextCapsules?.some((c) => c.targetId === "x" || c.targetId === "doc_cap_900")).toBe(false);
  });

  it("a plain message carries no capsule array", async () => {
    const threadId = await botThread();
    const msg = await postMessage(threadId, { contextCapsules: "nope" });
    expect(msg.contextCapsules ?? null).toBeNull();
  });
});
