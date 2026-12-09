import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { deduplicateRepeatedBotReply } from "../ai/runner.ts";
import { mergeStreamTextChunk } from "../ai/stream-exec.ts";
import { startThreePaceServer } from "../index.ts";
import { WORKFLOW_NET_RUNS_KV_KEY } from "../runtime/workflow-net.ts";

const cleanupFns: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  while (cleanupFns.length > 0) {
    const fn = cleanupFns.pop()!;
    await fn();
  }
});

async function startTempServer() {
  process.env.THREE_PACE_TEST_MODE = "1";
  process.env.THREE_PACE_DEMO_SEED = "1";
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "3pace-mobile-parity-wave-"));
  const srv = await startThreePaceServer({ dataDir: dir, port: 0, host: "127.0.0.1" });
  cleanupFns.push(async () => {
    await srv.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return { dir, srv };
}

describe("Mobile Parity Wave — Server Fixes", () => {
  describe("1. deduplicateRepeatedBotReply & stream-exec chunk dedupe", () => {
    const longBody =
      "已完成移动端同步包体积分析与精简改造：workflowNetRuns 裁剪至最近 10 条并移除 outputs/logs，messagesByThread 限制单会话消息数并保留 streaming 与卡片，超大文档正文在 slim 模式下置空按需拉取。";

    it("collapses exact doubled replies without preamble", () => {
      const doubled = `${longBody}\n\n${longBody}`;
      expect(deduplicateRepeatedBotReply(doubled)).toBe(longBody);
    });

    it("collapses doubled replies after a 1-line preamble", () => {
      const withPreamble = `同步包精简重打中...\n${longBody}\n${longBody}`;
      expect(deduplicateRepeatedBotReply(withPreamble)).toBe(`同步包精简重打中...\n${longBody}`);

      const withBlankLinePreamble = `同步包精简重打中...\n\n${longBody}\n\n${longBody}`;
      expect(deduplicateRepeatedBotReply(withBlankLinePreamble)).toBe(`同步包精简重打中...\n\n${longBody}`);
    });

    it("preserves normal non-duplicated text and short repeated lines (< 60 chars)", () => {
      const normal = `同步包精简重打中...\n${longBody}\n后续验证结果一切正常，所有单测均已通过。`;
      expect(deduplicateRepeatedBotReply(normal)).toBe(normal);

      const shortRepeat = "好的，马上处理。\n好的，马上处理。";
      expect(deduplicateRepeatedBotReply(shortRepeat)).toBe(shortRepeat);
    });

    it("mergeStreamTextChunk ignores already-contained full message and replaces when superset", () => {
      const acc = `同步包精简重打中...\n${longBody}`;
      const ignored = mergeStreamTextChunk(acc, longBody, "antigravity-acp", true);
      expect(ignored.next).toBe(acc);
      expect(ignored.delta).toBe("");

      const superset = `${acc}\n全部完成！`;
      const replaced = mergeStreamTextChunk(acc, superset, "antigravity-acp", true);
      expect(replaced.next).toBe(superset);
      expect(replaced.delta).toBe("\n全部完成！");
    });
  });

  describe("2. GET /api/bootstrap?slim=1 compaction", () => {
    it("caps workflowNetRuns to 10 with compact metadata, caps messagesByThread, and strips >8KB doc content", async () => {
      const { srv } = await startTempServer();
      const snap = srv.store.getSnapshot();
      const threadId = snap.threads[0]!.id;
      const now = Date.now();

      // Seed 15 heavy workflowNetRuns
      const heavyRuns = Array.from({ length: 15 }, (_, i) => ({
        id: `wfr_${i}`,
        netId: `net_${i}`,
        netName: `Workflow Net #${i}`,
        threadId,
        kind: "manual" as const,
        status: "completed" as const,
        currentNodeId: `node_end_${i}`,
        currentNodeIds: [`node_end_${i}`],
        error: i === 14 ? "sample error" : undefined,
        nodeStates: {
          n1: {
            status: "done" as const,
            output: "X".repeat(20_000),
            startedAt: now - 5000 + i,
            finishedAt: now - 1000 + i,
          },
        },
        outputs: { n1: "Y".repeat(20_000) },
        nodeLogs: ["L".repeat(10_000)],
        logs: ["G".repeat(10_000)],
        prompt: "P".repeat(5_000),
        input: { raw: "I".repeat(5_000) },
        contextSummary: "C".repeat(5_000),
        startedAt: now - 10_000 + i * 100,
        finishedAt: now - 5_000 + i * 100,
        updatedAt: now + i * 100,
      }));
      srv.store.setKv(WORKFLOW_NET_RUNS_KV_KEY, heavyRuns);

      // Seed 60 messages in threadId (including an early streaming message + recent card/docRefs)
      // and oversized + small + sheet docs
      srv.store.mutate("seed_slim_bootstrap_data", (draft) => {
        const t = draft.threads.find((x) => x.id === threadId)!;
        t.lastMessageAt = now + 100_000;
        draft.messagesByThread[threadId] = Array.from({ length: 60 }, (_, i) => ({
          id: `msg_bulk_${i}`,
          threadId,
          senderId: "usr_me",
          senderName: "Sen",
          role: i === 0 ? ("bot" as const) : ("user" as const),
          kind: "text" as const,
          text: `Bulk message #${i}`,
          ...(i === 0 ? { streaming: true } : {}),
          ...(i === 59
            ? {
                docRefs: [{ docId: "doc_large", title: "Large Doc", kind: "doc" as const, action: "created" as const }],
              }
            : {}),
          createdAt: now + i,
        }));

        draft.docs.push(
          {
            id: "doc_large",
            title: "Large Doc",
            kind: "doc",
            ownerId: draft.me.id,
            ownerName: draft.me.name,
            visibility: "private",
            grants: [],
            content: "D".repeat(12_000),
            createdBy: "person",
            createdAt: now,
            updatedAt: now,
          },
          {
            id: "doc_small_sheet",
            title: "Small Sheet",
            kind: "sheet",
            ownerId: draft.me.id,
            ownerName: draft.me.name,
            visibility: "private",
            grants: [],
            content: "short summary",
            sheets: [
              {
                id: "sh1",
                title: "Sheet1",
                frozenRows: 1,
                frozenCols: 0,
                colWidths: [120, 120],
                rows: [
                  [{ raw: "A" }, { raw: "B" }],
                  [{ raw: "1" }, { raw: "2" }],
                ],
              },
            ],
            createdBy: "person",
            createdAt: now,
            updatedAt: now,
          },
        );
      });

      const res = await fetch(`${srv.baseUrl}/api/bootstrap?slim=1`);
      expect(res.status).toBe(200);
      const data = (await res.json()) as {
        workflowNetRuns: Array<Record<string, unknown>>;
        messagesByThread: Record<string, Array<{ id: string; streaming?: boolean; docRefs?: unknown[] }>>;
        docs: Array<{ id: string; content: string; sheets?: unknown[] }>;
      };

      // workflowNetRuns: capped at 10, most recent first, heavy fields stripped
      expect(data.workflowNetRuns).toHaveLength(10);
      const newestRun = data.workflowNetRuns[0]!;
      expect(newestRun.id).toBe("wfr_14");
      expect(newestRun.netId).toBe("net_14");
      expect(newestRun.netName).toBe("Workflow Net #14");
      expect(newestRun.status).toBe("completed");
      expect(newestRun.error).toBe("sample error");
      expect(newestRun.currentNodeIds).toEqual(["node_end_14"]);
      expect(newestRun.outputs).toBeUndefined();
      expect(newestRun.nodeLogs).toBeUndefined();
      expect(newestRun.logs).toBeUndefined();
      expect(newestRun.prompt).toBeUndefined();
      expect(newestRun.input).toBeUndefined();
      expect(newestRun.contextSummary).toBeUndefined();
      const nodeStates = newestRun.nodeStates as Record<string, Record<string, unknown>>;
      expect(nodeStates.n1?.status).toBe("done");
      expect(nodeStates.n1?.output).toBeUndefined();

      // messagesByThread: capped <= 40, preserves streaming message & docRefs on latest
      const threadMsgs = data.messagesByThread[threadId] ?? [];
      expect(threadMsgs.length).toBeLessThanOrEqual(40);
      expect(threadMsgs.some((m) => m.id === "msg_bulk_0" && m.streaming === true)).toBe(true);
      const lastMsg = threadMsgs[threadMsgs.length - 1]!;
      expect(lastMsg.id).toBe("msg_bulk_59");
      expect(lastMsg.docRefs).toHaveLength(1);

      // docs (v0.6.5 Slim Docs): slim bootstrap strips ALL doc bodies (content/sheets) and keeps metadata;
      // full bodies are fetched lazily via GET /api/docs/:docId
      const largeDoc = data.docs.find((d) => d.id === "doc_large");
      expect(largeDoc).toBeDefined();
      expect(largeDoc?.content).toBe("");
      const smallSheet = data.docs.find((d) => d.id === "doc_small_sheet") as
        | { id: string; title?: string; kind?: string; content: string; sheets?: unknown[] }
        | undefined;
      expect(smallSheet).toBeDefined();
      expect(smallSheet?.title).toBe("Small Sheet");
      expect(smallSheet?.kind).toBe("sheet");
      expect(smallSheet?.content).toBe("");
      expect(smallSheet?.sheets).toBeUndefined();
      const fullSheetRes = await fetch(`${srv.baseUrl}/api/docs/doc_small_sheet`);
      expect(fullSheetRes.status).toBe(200);
      const fullSheet = (await fullSheetRes.json()) as { doc: { content: string; sheets?: unknown[] } };
      expect(fullSheet.doc.content).toBe("short summary");
      expect(fullSheet.doc.sheets).toHaveLength(1);
      const fullLargeRes = await fetch(`${srv.baseUrl}/api/docs/doc_large`);
      expect(fullLargeRes.status).toBe(200);
      const fullLarge = (await fullLargeRes.json()) as { doc: { content: string } };
      expect(fullLarge.doc.content.length).toBe(12_000);
    });
  });

  describe("3. POST /api/threads/:threadId/stop handles remote friend bots gracefully", () => {
    it("returns remoteStoppedBotIds and never fails local stop when remote bot peer is unreachable", async () => {
      const { srv } = await startTempServer();
      const threadId = srv.store.getSnapshot().threads[0]!.id;

      srv.store.mutate("seed_remote_busy_bot", (draft) => {
        const baseBot = draft.bots[0]!;
        draft.bots.push({
          ...baseBot,
          id: "bot_remote_friend_1",
          name: "RemoteModric",
          engine: "gemini",
          model: "gemini-2.5-pro",
          busy: true,
          turnPhase: "thinking",
          activeThreadId: threadId,
          isRemoteFriendBot: true,
          ownerNodeId: "node_offline_peer_xyz",
        });
      });

      const res = await fetch(`${srv.baseUrl}/api/threads/${encodeURIComponent(threadId)}/stop`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      expect(res.status).toBe(200);
      const body = (await res.json()) as {
        ok: boolean;
        stopped: boolean;
        clearedQueued: number;
        remoteStoppedBotIds: string[];
      };
      expect(body.ok).toBe(true);
      expect(Array.isArray(body.remoteStoppedBotIds)).toBe(true);
    });
  });
});
