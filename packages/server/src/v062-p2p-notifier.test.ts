import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Bot, DocItem, Friend, Group, Message, ServerEvent } from "@3pace/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cleanupStaleP2pLiveMessages, ThreePaceStore } from "./db.ts";
import { type RunningThreePaceServer, startThreePaceServer } from "./index.ts";
import { P2pSyncCoordinator } from "./p2p/sync.ts";

describe("v0.6.2 P2P ghost p2p_live_* fixes, Silent Notifier, and Doc Export / Clipboard Files", () => {
  describe("P2P Remote Bot Ghost p2p_live_* Cleanup", () => {
    let tmpDir: string;
    let store: ThreePaceStore;
    let sync: P2pSyncCoordinator;

    const peerNodeId = "iroh://peer-jasper-0001";
    const groupId = "grp_ghost_fix";
    const threadId = "thr_ghost_fix";
    const secondThreadId = "thr_ghost_fix_2";
    const remoteBotId = "bot_remote_modric";

    beforeEach(() => {
      process.env.THREE_PACE_TEST_MODE = "1";
      process.env.THREE_PACE_DEMO_SEED = "0";
      tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "3pace-v062-p2p-"));
      store = new ThreePaceStore(tmpDir);
      sync = new P2pSyncCoordinator(store);

      const now = Date.now();
      store.mutate("seed_v062_p2p_fixture", (snap) => {
        snap.me.irohNodeId = "iroh://local-me-0000";

        const friend: Friend = {
          id: "fr_peer_jasper",
          name: "Jasper",
          irohNodeId: peerNodeId,
          status: "online",
          note: "",
          dmThreadId: "thr_dm_jasper",
          addedAt: now,
        };
        snap.friends.push(friend);

        const remoteBot: Bot = {
          id: remoteBotId,
          name: "Modric",
          title: "Remote Engineer Bot",
          ownerId: friend.id,
          ownerName: friend.name,
          ownerDeviceName: "Jasper Mac",
          ownerNodeId: peerNodeId,
          isRemoteFriendBot: true,
          engine: "claude",
          model: "claude-sonnet-4-6",
          memoryGeneral: "",
          memoryOwnerPrivate: "",
          systemPrompt: "You are Modric.",
          callPolicy: {
            allowedCallers: [snap.me.id, friend.id],
            allowChatAndRead: true,
            allowDocAndSheetWrite: true,
            allowShellExecution: true,
            allowMiniAppWrite: true,
            allowBrowserControl: false,
            exposeOwnerPrivateMemoryInGroups: false,
          },
          skillIds: [],
          busy: false,
          turnPhase: "idle",
          currentActivity: null,
          dmThreadId: "thr_dm_remote_modric",
          createdAt: now,
        };
        snap.bots.push(remoteBot);

        const group: Group = {
          id: groupId,
          name: "Ghost Fix Room",
          memberFriendIds: [friend.id],
          memberBotIds: [remoteBotId],
          defaultResponder: { kind: "auto" },
          threadId,
          createdAt: now,
        };
        snap.groups.push(group);

        snap.threads.push(
          {
            id: threadId,
            kind: "group",
            title: group.name,
            targetId: groupId,
            pinned: false,
            unreadCount: 0,
            lastMessagePreview: "",
            lastMessageAt: now,
            hidden: false,
          },
          {
            id: secondThreadId,
            kind: "group",
            title: "Other Room",
            targetId: "grp_other",
            pinned: false,
            unreadCount: 0,
            lastMessagePreview: "",
            lastMessageAt: now,
            hidden: false,
          },
        );
      });
    });

    afterEach(() => {
      store.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    });

    it("1. idle bot-status WITHOUT threadId cleans up stuck p2p_live_* ghost cards across all threads", () => {
      const now = Date.now();
      const events: ServerEvent[] = [];
      const unsub = store.subscribe((ev) => events.push(ev));

      // Seed an empty ghost in threadId and a non-empty streaming p2p_live_* in secondThreadId
      store.mutate("seed_ghosts", (snap) => {
        snap.messagesByThread[threadId] = [
          {
            id: "p2p_live_a8051676",
            threadId,
            role: "bot",
            kind: "text",
            senderName: "Modric",
            senderBotId: remoteBotId,
            text: "",
            streaming: true,
            liveTaskCard: {
              taskLineId: "remote_tl_p2p_live_a8051676",
              mode: "solo",
              specEnabled: false,
              approvalRequired: false,
              phase: "running",
              leadBotId: remoteBotId,
              title: "Modric 执行中",
              startedAt: now - 3_000,
              updatedAt: now - 1_000,
              toolCallCount: 2,
              steps: [{ id: "s1", title: "Analyzing", status: "running" }],
            },
            createdAt: now - 3_000,
          } as Message,
        ];
        snap.messagesByThread[secondThreadId] = [
          {
            id: "p2p_live_nonempty_1",
            threadId: secondThreadId,
            role: "bot",
            kind: "text",
            senderName: "Modric",
            senderBotId: remoteBotId,
            text: "Partial streamed summary",
            streaming: true,
            liveTaskCard: {
              taskLineId: "remote_tl_p2p_live_nonempty_1",
              mode: "solo",
              specEnabled: false,
              approvalRequired: false,
              phase: "running",
              leadBotId: remoteBotId,
              title: "Modric 执行中",
              startedAt: now - 2_000,
              updatedAt: now - 500,
              toolCallCount: 1,
              steps: [],
            },
            createdAt: now - 2_000,
          } as Message,
        ];
      });

      // Remote peer sends idle status with threadId = null (activeThreadId cleared on completion)
      const res = sync.handleIncomingBotTurnStatus(
        {
          fromNodeId: peerNodeId,
          botId: remoteBotId,
          botName: "Modric",
          threadId: null,
          busy: false,
          turnPhase: "idle",
          at: now,
        },
        peerNodeId,
      );
      unsub();

      expect(res.ok).toBe(true);
      const snapAfter = store.getSnapshot();
      // Empty ghost removed
      expect(snapAfter.messagesByThread[threadId] ?? []).toHaveLength(0);
      // message_deleted event emitted for the removed empty ghost
      expect(
        events.some((ev) => {
          const raw = ev as unknown as { type?: string; threadId?: string; messageId?: string };
          return raw.type === "message_deleted" && raw.threadId === threadId && raw.messageId === "p2p_live_a8051676";
        }),
      ).toBe(true);
      // Non-empty streaming message finalized instead of deleted
      const finalized = (snapAfter.messagesByThread[secondThreadId] ?? []).find(
        (m) => m.id === "p2p_live_nonempty_1",
      ) as (Message & { streaming?: boolean }) | undefined;
      expect(finalized).toBeDefined();
      expect(finalized?.streaming).toBe(false);
      expect(finalized?.liveTaskCard?.phase).toBe("completed");
    });

    it("2. out-of-order late busy:true bot-status does NOT resurrect p2p_live_* after final msg_* reply landed", () => {
      const now = Date.now();
      store.mutate("seed_final_reply", (snap) => {
        snap.messagesByThread[threadId] = [
          {
            id: "msg_final_modric_01",
            threadId,
            role: "bot",
            kind: "text",
            senderName: "Modric",
            senderBotId: remoteBotId,
            text: "Done! Everything is deployed.",
            createdAt: now,
          },
        ];
      });

      // Late out-of-order busy:true status packet arrives for the same turn
      const res = sync.handleIncomingBotTurnStatus(
        {
          fromNodeId: peerNodeId,
          botId: remoteBotId,
          botName: "Modric",
          threadId,
          groupId,
          busy: true,
          turnPhase: "testing",
          currentActivity: "Running build...",
          startedAt: now - 1_500,
          at: now + 500,
          toolCalls: [{ id: "tc_1", name: "bash", status: "running" }],
        },
        peerNodeId,
      );

      expect(res.ok).toBe(true);
      const msgs = store.getSnapshot().messagesByThread[threadId] ?? [];
      expect(msgs).toHaveLength(1);
      expect(msgs[0]!.id).toBe("msg_final_modric_01");
      expect(msgs.some((m) => m.id.startsWith("p2p_live_"))).toBe(false);
    });

    it("3. startup cleanupStaleP2pLiveMessages removes empty p2p_live_* ghosts and finalizes stale running cards", () => {
      const now = Date.now();
      store.mutate("seed_boot_ghosts", (snap) => {
        snap.messagesByThread[threadId] = [
          {
            id: "p2p_live_a8051676",
            threadId,
            role: "bot",
            kind: "text",
            senderName: "Modric",
            senderBotId: remoteBotId,
            text: "",
            streaming: true,
            createdAt: now - 10_000,
          } as Message,
          {
            id: "p2p_live_kept_text",
            threadId,
            role: "bot",
            kind: "text",
            senderName: "Modric",
            senderBotId: remoteBotId,
            text: "Some streamed text without a separate final message",
            streaming: true,
            liveTaskCard: {
              taskLineId: "remote_tl_kept",
              mode: "solo",
              specEnabled: false,
              approvalRequired: false,
              phase: "running",
              leadBotId: remoteBotId,
              title: "Modric 执行中",
              startedAt: now - 9_000,
              updatedAt: now - 8_000,
              toolCallCount: 1,
              steps: [],
            },
            createdAt: now - 9_000,
          } as Message,
        ];
      });

      const snap = store.getSnapshot();
      const changed = cleanupStaleP2pLiveMessages(snap);
      expect(changed).toBe(true);
      const remaining = snap.messagesByThread[threadId] ?? [];
      expect(remaining.map((m) => m.id)).toEqual(["p2p_live_kept_text"]);
      const kept = remaining[0] as Message & { streaming?: boolean };
      expect(kept.streaming).toBe(false);
      expect(kept.liveTaskCard?.phase).toBe("completed");
    });
  });

  describe("Silent Notifier API & Doc Export / Resolve Clipboard Files API", () => {
    let tmpDir: string;
    let srv: RunningThreePaceServer;
    let savedDemoSeed: string | undefined;
    let savedTestMode: string | undefined;
    let savedDisableChromePdf: string | undefined;

    beforeEach(async () => {
      savedDemoSeed = process.env.THREE_PACE_DEMO_SEED;
      savedTestMode = process.env.THREE_PACE_TEST_MODE;
      savedDisableChromePdf = process.env.THREE_PACE_DISABLE_CHROME_PDF;
      process.env.THREE_PACE_TEST_MODE = "1";
      process.env.THREE_PACE_DEMO_SEED = "1";
      process.env.THREE_PACE_DISABLE_CHROME_PDF = "1";
      tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "3pace-v062-api-"));
      srv = await startThreePaceServer({ port: 0, host: "127.0.0.1", dataDir: tmpDir });
    });

    afterEach(async () => {
      await srv.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
      if (savedDemoSeed === undefined) delete process.env.THREE_PACE_DEMO_SEED;
      else process.env.THREE_PACE_DEMO_SEED = savedDemoSeed;
      if (savedTestMode === undefined) delete process.env.THREE_PACE_TEST_MODE;
      else process.env.THREE_PACE_TEST_MODE = savedTestMode;
      if (savedDisableChromePdf === undefined) delete process.env.THREE_PACE_DISABLE_CHROME_PDF;
      else process.env.THREE_PACE_DISABLE_CHROME_PDF = savedDisableChromePdf;
    });

    it("4. POST /api/internal/notify creates an isNotifier message with custom senderName/badge and triggers 0 AI turns", async () => {
      const snapBefore = srv.store.getSnapshot();
      const group = snapBefore.groups[0]!;
      const beforeCount = (snapBefore.messagesByThread[group.threadId] ?? []).length;

      const res = await fetch(`${srv.baseUrl}/api/internal/notify`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          groupName: group.name,
          senderName: "CI 部署监控",
          badge: "CI",
          color: "#10b981",
          text: "✅ @all Production build #42 passed in 38s.",
        }),
      });
      expect(res.status).toBe(200);
      const data = (await res.json()) as { ok: boolean; threadId: string; message: Message };
      expect(data.ok).toBe(true);
      expect(data.threadId).toBe(group.threadId);
      expect(data.message).toMatchObject({
        role: "bot",
        kind: "text",
        isNotifier: true,
        senderName: "CI 部署监控",
        notifierBadge: "CI",
        notifierColor: "#10b981",
      });

      // Wait briefly and verify 0 AI bot replies were triggered
      await new Promise((r) => setTimeout(r, 150));
      const snapAfter = srv.store.getSnapshot();
      const msgsAfter = snapAfter.messagesByThread[group.threadId] ?? [];
      expect(msgsAfter.length).toBe(beforeCount + 1);
      expect(snapAfter.bots.every((b) => !b.busy)).toBe(true);

      // Also verify alias POST /api/notifiers/send works by threadId
      const aliasRes = await fetch(`${srv.baseUrl}/api/notifiers/send`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          threadId: group.threadId,
          senderName: "Cron 巡检",
          text: "Daily backup complete.",
        }),
      });
      expect(aliasRes.status).toBe(200);
      const aliasData = (await aliasRes.json()) as { ok: boolean; message: Message };
      expect(aliasData.ok).toBe(true);
      expect(aliasData.message.isNotifier).toBe(true);
      expect(aliasData.message.notifierBadge).toBe("通知器");
    });

    it("5. GET /api/docs/:docId/export (md, csv, html, pdf) and POST /api/docs/resolve-clipboard-files work end-to-end", async () => {
      const now = Date.now();
      const mdDocId = "doc_v062_md";
      const sheetDocId = "doc_v062_sheet";
      const binDocId = "doc_v062_pdf";

      // Create a real binary attachment on disk
      const attDir = path.join(srv.store.dataDir, "attachments");
      fs.mkdirSync(attDir, { recursive: true });
      const binDiskPath = path.join(attDir, "att_v062-sample.pdf");
      fs.writeFileSync(binDiskPath, "%PDF-1.4\n%test\n");

      srv.store.mutate("seed_v062_docs", (snap) => {
        const docs: DocItem[] = [
          {
            id: mdDocId,
            title: "Release Notes v0.6.2",
            kind: "doc",
            content: "# Release Notes\n\n- Ghost card fixed\n- Silent notifier added",
            visibility: "private",
            grants: [],
            createdBy: "person",
            createdAt: now,
            ownerId: snap.me.id,
            ownerName: snap.me.name,
            updatedAt: now,
          },
          {
            id: sheetDocId,
            title: "Q4 Metrics",
            kind: "sheet",
            content: "",
            visibility: "private",
            grants: [],
            createdBy: "person",
            createdAt: now,
            sheets: [
              {
                id: "tab_1",
                title: "Summary",
                frozenRows: 1,
                frozenCols: 0,
                colWidths: [140, 140],
                rows: [
                  [{ raw: "Metric" }, { raw: "Value" }],
                  [{ raw: "DAU" }, { raw: "1200" }],
                ],
              },
            ],
            ownerId: snap.me.id,
            ownerName: snap.me.name,
            updatedAt: now,
          },
          {
            id: binDocId,
            title: "Architecture Spec.pdf",
            kind: "pdf",
            content: "",
            visibility: "private",
            grants: [],
            createdBy: "person",
            createdAt: now,
            fileAttachmentId: "att_v062",
            fileName: "sample.pdf",
            fileUrl: "/api/attachments/att_v062/sample.pdf",
            ownerId: snap.me.id,
            ownerName: snap.me.name,
            updatedAt: now,
          },
        ];
        snap.docs.push(...docs);
      });

      // 1) Export Markdown
      const mdRes = await fetch(`${srv.baseUrl}/api/docs/${mdDocId}/export?format=md`);
      expect(mdRes.status).toBe(200);
      expect(mdRes.headers.get("content-type")).toContain("text/markdown");
      expect(await mdRes.text()).toContain("# Release Notes");

      // 2) Export CSV (UTF-8 BOM)
      const csvRes = await fetch(`${srv.baseUrl}/api/docs/${sheetDocId}/export?format=csv`);
      expect(csvRes.status).toBe(200);
      expect(csvRes.headers.get("content-type")).toContain("text/csv");
      const csvBuf = Buffer.from(await csvRes.arrayBuffer());
      expect(csvBuf[0]).toBe(0xef);
      expect(csvBuf[1]).toBe(0xbb);
      expect(csvBuf[2]).toBe(0xbf);
      const csvText = csvBuf.subarray(3).toString("utf8");
      expect(csvText).toContain("Metric,Value");
      expect(csvText).toContain("DAU,1200");

      // 3) Export HTML & PDF (with Chrome disabled in test env -> clean HTML fallback)
      const pdfRes = await fetch(`${srv.baseUrl}/api/docs/${sheetDocId}/export?format=pdf`);
      expect(pdfRes.status).toBe(200);
      expect(await pdfRes.text()).toContain("Q4 Metrics");

      // 4) Resolve clipboard files (mix of binary doc, markdown doc, sheet doc, and fileUrl)
      const clipRes = await fetch(`${srv.baseUrl}/api/docs/resolve-clipboard-files`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          docIds: [binDocId, mdDocId, sheetDocId],
          fileUrls: ["/api/attachments/att_v062/sample.pdf"],
        }),
      });
      expect(clipRes.status).toBe(200);
      const clipData = (await clipRes.json()) as { ok: boolean; filePaths: string[] };
      expect(clipData.ok).toBe(true);
      expect(clipData.filePaths).toHaveLength(3); // deduplicated binary path + md + csv
      expect(fs.realpathSync(clipData.filePaths[0]!)).toBe(fs.realpathSync(binDiskPath));
      expect(clipData.filePaths[1]!.endsWith(".md")).toBe(true);
      expect(fs.readFileSync(clipData.filePaths[1]!, "utf8")).toContain("# Release Notes");
      expect(clipData.filePaths[2]!.endsWith(".csv")).toBe(true);
      expect(fs.readFileSync(clipData.filePaths[2]!, "utf8")).toContain("DAU,1200");
    });
  });
});
