import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { DocItem } from "@3pace/shared";
import { ThreePaceStore } from "../db.ts";
import { createRequestHandler } from "../routes.ts";
import { acquireEngineIpSlot, DEFAULT_ENGINE_MAX_CONCURRENCY, getEngineMaxConcurrency } from "../ai/engines.ts";
import { isReadOnlyQueryPrompt, resolveTurnWorkflowSnapshot } from "../ai/runner.ts";
import {
  formatTaskCardPreview,
  formatTaskCardPushNotification,
  stripLeadingBotMentions,
} from "../runtime/push-notify.ts";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("Server 6-fix batch verification", () => {
  it("#1 formats task_card push notifications cleanly by phase and strips @Bot prefix", () => {
    expect(stripLeadingBotMentions("@克罗斯 检查一下Apex Hub小程序编辑权限")).toBe(
      "检查一下Apex Hub小程序编辑权限",
    );

    const approvalPush = formatTaskCardPushNotification(
      {
        kind: "task_card",
        senderName: "克罗斯",
        text: "@克罗斯 检查一下Apex Hub小程序编辑权限",
        liveTaskCard: {
          taskLineId: "tl_1",
          mode: "solo",
          specEnabled: false,
          approvalRequired: true,
          phase: "awaiting_approval",
          leadBotId: "bot_1",
          title: "@克罗斯 检查一下Apex Hub小程序编辑权限",
          startedAt: Date.now(),
          updatedAt: Date.now(),
          steps: [],
        },
      },
      { isGroup: true, threadTitle: "三维AI量化引擎" },
    );
    expect(approvalPush).toEqual({
      kind: "approval",
      title: "三维AI量化引擎",
      body: "克罗斯：提交了执行计划，待你审批",
    });

    // Transient running/dispatching phases skip noisy pushes
    const runningPush = formatTaskCardPushNotification(
      {
        kind: "task_card",
        senderName: "克罗斯",
        text: "@克罗斯 检查一下Apex Hub小程序编辑权限",
        liveTaskCard: {
          taskLineId: "tl_1",
          mode: "solo",
          specEnabled: false,
          approvalRequired: false,
          phase: "running",
          leadBotId: "bot_1",
          title: "@克罗斯 检查一下Apex Hub小程序编辑权限",
          startedAt: Date.now(),
          updatedAt: Date.now(),
          steps: [],
        },
      },
      { isGroup: true, threadTitle: "三维AI量化引擎" },
    );
    expect(runningPush).toBeNull();

    const completedPush = formatTaskCardPushNotification(
      {
        kind: "task_card",
        senderName: "克罗斯",
        liveTaskCard: {
          taskLineId: "tl_1",
          mode: "solo",
          specEnabled: false,
          approvalRequired: false,
          phase: "completed",
          leadBotId: "bot_1",
          title: "@克罗斯 检查一下Apex Hub小程序编辑权限",
          startedAt: Date.now(),
          updatedAt: Date.now(),
          steps: [],
        },
      },
      { isGroup: true, threadTitle: "三维AI量化引擎" },
    );
    expect(completedPush).toEqual({
      kind: "message",
      title: "三维AI量化引擎",
      body: "克罗斯：已完成任务",
    });

    expect(
      formatTaskCardPreview({
        kind: "task_card",
        liveTaskCard: {
          taskLineId: "tl_1",
          mode: "solo",
          specEnabled: false,
          approvalRequired: true,
          phase: "awaiting_approval",
          leadBotId: "bot_1",
          title: "@克罗斯 检查一下Apex Hub小程序编辑权限",
          startedAt: Date.now(),
          updatedAt: Date.now(),
          steps: [],
        },
      }),
    ).toBe("提交了执行计划，待你审批：检查一下Apex Hub小程序编辑权限");
  });

  it("#2 acquireEngineIpSlot defaults to 16 concurrent slots and prevents cross-account starvation", async () => {
    expect(DEFAULT_ENGINE_MAX_CONCURRENCY).toBe(16);
    expect(getEngineMaxConcurrency()).toBe(16);

    const releases: Array<() => void> = [];
    for (let i = 0; i < 6; i += 1) {
      releases.push(await acquireEngineIpSlot("codex", "acc_parallel", "http://127.0.0.1:18080"));
    }

    const order: string[] = [];
    const accBPromise = acquireEngineIpSlot("codex", "acc_other", "http://127.0.0.1:18080").then((rel) => {
      order.push("acc_other");
      rel();
    });
    // A new acc_parallel request arriving AFTER acc_other is queued must NOT starve acc_other
    const accAQueuedPromise = acquireEngineIpSlot("codex", "acc_parallel", "http://127.0.0.1:18080").then((rel) => {
      order.push("acc_parallel_late");
      rel();
    });

    for (const rel of releases) rel();
    await Promise.all([accBPromise, accAQueuedPromise]);
    expect(order).toEqual(["acc_other", "acc_parallel_late"]);
  });

  it("#3 getSnapshotReadOnly avoids cloning and no-op mutate skips SQLite write", () => {
    const dir = makeTempDir("3pace-fix3-");
    const store = new ThreePaceStore(dir);
    try {
      const ro1 = store.getSnapshotReadOnly();
      const ro2 = store.getSnapshotReadOnly();
      expect(ro1).toBe(ro2);

      const commitsBefore = store.getPersistenceStats().totalDifferentialCommits;
      store.mutate("p2p_reconcile_noop_test", () => {
        // intentional no-op
      });
      const statsAfter = store.getPersistenceStats();
      expect(statsAfter.totalDifferentialCommits).toBe(commitsBefore);
      expect(statsAfter.lastEntitiesWritten).toBe(0);
      expect(statsAfter.lastMessagesWritten).toBe(0);
    } finally {
      store.close();
    }
  });

  it("#4 detects read-only queries, honors requirePlanApproval=false, and clears stale legacy solo approval on boot", () => {
    expect(isReadOnlyQueryPrompt("@克罗斯 检查一下Apex Hub小程序编辑权限")).toBe(true);
    expect(isReadOnlyQueryPrompt("@克罗斯 请修改并重构这个模块")).toBe(false);

    const dir = makeTempDir("3pace-fix4-");
    const groupId = "grp_stale_solo_test";
    const threadId = "thr_stale_solo_test";
    const store1 = new ThreePaceStore(dir);
    try {
      store1.mutate("seed_stale_group", (snap) => {
        const now = Date.now();
        snap.threads.push({
          id: threadId,
          kind: "group",
          targetId: groupId,
          title: "三维AI量化引擎",
          unreadCount: 0,
          pinned: false,
          hidden: false,
          lastMessageAt: now,
          lastMessagePreview: "",
        });
        snap.groups.push({
          id: groupId,
          name: "三维AI量化引擎",
          threadId,
          memberBotIds: [],
          memberFriendIds: [],
          projectId: null,
          defaultResponder: { kind: "mention_only" },
          workflowMode: "solo",
          requirePlanApproval: true,
          activeRhythmId: null,
          activeWorkflowId: null,
          createdAt: now,
        });
      });
      // Explicit requirePlanApproval: false always disables approval
      const wfOff = resolveTurnWorkflowSnapshot(store1.getSnapshot(), threadId, {
        requirePlanApproval: false,
      });
      expect(wfOff.approvalMode).toBe("off");
    } finally {
      store1.close();
    }

    // Reopen store from disk: boot migration clears stale solo + requirePlanApproval on group without workflow/rhythm
    const store2 = new ThreePaceStore(dir);
    try {
      const migrated = store2.getSnapshot().groups.find((g) => g.id === groupId);
      expect(migrated?.requirePlanApproval).toBe(false);
      expect(migrated?.workflowTopMode).toBe("none");
    } finally {
      store2.close();
    }
  });

  it("#5 & #7 support miniAppId-scoped scriptRoutines and native PDF docs via HTTP API + bootstrap?slim=1", async () => {
    const dir = makeTempDir("3pace-fix57-");
    const store = new ThreePaceStore(dir);
    let port = 0;
    const handler = createRequestHandler(store, () => port);
    const server = http.createServer((req, res) => {
      void handler(req, res);
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const addr = server.address();
    port = typeof addr === "object" && addr ? addr.port : 0;
    const baseUrl = `http://127.0.0.1:${port}`;

    try {
      // #5: Create script routine scoped to miniAppId and filter via GET
      const createSrRes = await fetch(`${baseUrl}/api/script-routines`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: "Apex Hub 定时抓取",
          command: "echo ok",
          schedule: "*/30 * * * *",
          miniAppId: "app_apex_hub",
          description: "同步 Apex Hub 数据",
        }),
      });
      expect(createSrRes.status).toBe(200);
      const createSrData = (await createSrRes.json()) as {
        ok: boolean;
        routine: { id: string; miniAppId?: string | null; description?: string | null };
      };
      expect(createSrData.ok).toBe(true);
      expect(createSrData.routine.miniAppId).toBe("app_apex_hub");
      expect(createSrData.routine.description).toBe("同步 Apex Hub 数据");

      const listFilteredRes = await fetch(`${baseUrl}/api/script-routines?miniAppId=app_apex_hub`);
      const listFiltered = (await listFilteredRes.json()) as {
        ok: boolean;
        scriptRoutines: Array<{ id: string; miniAppId?: string | null }>;
      };
      expect(listFiltered.ok).toBe(true);
      expect(listFiltered.scriptRoutines.some((r) => r.id === createSrData.routine.id)).toBe(true);

      // Verify MCP server exposes register_script_routine & list_script_routines
      const mcpSource = fs.readFileSync(
        path.resolve(import.meta.dirname, "../ai/collab-mcp-server.mjs"),
        "utf8",
      );
      expect(mcpSource).toContain('name: "register_script_routine"');
      expect(mcpSource).toContain('name: "list_script_routines"');

      // #7a: POST /api/docs with kind: "pdf" and dataBase64 upload
      const pdfBytes = Buffer.from("%PDF-1.4\n%fake-pdf\n%%EOF\n", "utf8");
      const uploadDocRes = await fetch(`${baseUrl}/api/docs`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: "季度财报",
          kind: "pdf",
          fileName: "q4-report.pdf",
          dataBase64: pdfBytes.toString("base64"),
        }),
      });
      expect(uploadDocRes.status).toBe(200);
      const uploadDocData = (await uploadDocRes.json()) as { ok: boolean; doc: DocItem };
      expect(uploadDocData.ok).toBe(true);
      expect(uploadDocData.doc.kind).toBe("pdf");
      expect(uploadDocData.doc.pdfUrl).toMatch(/^\/api\/attachments\//);
      expect(uploadDocData.doc.pdfAttachmentId).toMatch(/^att_/);
      expect(uploadDocData.doc.pdfFileName).toBe("q4-report.pdf");
      expect(uploadDocData.doc.pdfSizeBytes).toBe(pdfBytes.length);

      // #7b: PATCH /api/docs/:id preserves PDF fields
      const patchRes = await fetch(`${baseUrl}/api/docs/${uploadDocData.doc.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: "季度财报（修订版）" }),
      });
      const patchData = (await patchRes.json()) as { ok: boolean; doc: DocItem };
      expect(patchData.ok).toBe(true);
      expect(patchData.doc.title).toBe("季度财报（修订版）");
      expect(patchData.doc.pdfUrl).toBe(uploadDocData.doc.pdfUrl);
      expect(patchData.doc.pdfAttachmentId).toBe(uploadDocData.doc.pdfAttachmentId);

      // #7c: POST /api/docs with direct pdfUrl (existing chat PDF attachment)
      const directDocRes = await fetch(`${baseUrl}/api/docs`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: "已存 PDF",
          kind: "pdf",
          pdfUrl: "/api/attachments/att_existing/spec.pdf",
          pdfAttachmentId: "att_existing",
          pdfFileName: "spec.pdf",
          pdfSizeBytes: 2048,
        }),
      });
      const directDocData = (await directDocRes.json()) as { ok: boolean; doc: DocItem };
      expect(directDocData.ok).toBe(true);
      expect(directDocData.doc.pdfUrl).toBe("/api/attachments/att_existing/spec.pdf");
      expect(directDocData.doc.pdfAttachmentId).toBe("att_existing");
      expect(directDocData.doc.pdfFileName).toBe("spec.pdf");
      expect(directDocData.doc.pdfSizeBytes).toBe(2048);

      // #7d: GET /api/bootstrap?slim=1 keeps PDF fields intact
      const slimRes = await fetch(`${baseUrl}/api/bootstrap?slim=1`);
      const slimData = (await slimRes.json()) as { docs: DocItem[] };
      const slimPdfDoc = slimData.docs.find((d) => d.id === uploadDocData.doc.id);
      expect(slimPdfDoc?.pdfUrl).toBe(uploadDocData.doc.pdfUrl);
      expect(slimPdfDoc?.pdfAttachmentId).toBe(uploadDocData.doc.pdfAttachmentId);
      expect(slimPdfDoc?.pdfFileName).toBe("q4-report.pdf");
      expect(slimPdfDoc?.pdfSizeBytes).toBe(pdfBytes.length);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      store.close();
    }
  });
});
