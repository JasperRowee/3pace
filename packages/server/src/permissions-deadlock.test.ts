import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import type {
  ActionCardPayload,
  AppBootstrapSnapshot,
  DocItem,
  Message,
  ReviewDiffItem,
  ServerEvent,
} from "@3pace/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { saveEngineConfig } from "./ai/engines.ts";
import { buildSystemContext, runSinglePrompt, startThreadAiRun, stopThreadAiRun } from "./ai/runner.ts";
import { postThreadMessage } from "./chat-engine.ts";
import { handleEntityMutations } from "./crud-handlers.ts";
import {
  type RunningThreePaceServer,
  checkBotCallPermission,
  invokeRegisteredTool,
  startThreePaceServer,
} from "./index.ts";
import { createActionCardAndNeedsYou } from "./permissions.ts";
import type { ToolInvokeInput } from "./tool-registry.ts";
import { resetLocalWorkspace, saveUserSettings, upsertVaultKey } from "./runtime/settings-store.ts";
import { evaluateMiniAppDomPolicy } from "./tool-miniapp-ops.ts";

describe("Zero-Deadlock Permissions, Empty-Workspace Safety & Anti-Hang Watchdog", () => {
  let tmpDir: string;
  let srv: RunningThreePaceServer;
  /** server-internal tool call with a server-derived caller (HTTP `callerUserId` claims are ignored by design) */
  const trustedInvoke = <T,>(input: ToolInvokeInput) => ({ status: 200, body: invokeRegisteredTool(srv.store, input) as unknown as T });
  let savedDemoSeed: string | undefined;
  let savedTestMode: string | undefined;

  beforeEach(async () => {
    savedDemoSeed = process.env.THREE_PACE_DEMO_SEED;
    savedTestMode = process.env.THREE_PACE_TEST_MODE;
    process.env.THREE_PACE_TEST_MODE = "1";
    process.env.THREE_PACE_DEMO_SEED = "1";
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "3pace-deadlock-test-"));
    srv = await startThreePaceServer({ port: 0, host: "127.0.0.1", dataDir: tmpDir });
  });

  afterEach(async () => {
    await srv.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
    if (savedDemoSeed === undefined) delete process.env.THREE_PACE_DEMO_SEED;
    else process.env.THREE_PACE_DEMO_SEED = savedDemoSeed;
    if (savedTestMode === undefined) delete process.env.THREE_PACE_TEST_MODE;
    else process.env.THREE_PACE_TEST_MODE = savedTestMode;
  });

  async function api<T = Record<string, unknown>>(
    baseUrl: string,
    pathname: string,
    init?: RequestInit,
  ): Promise<{ status: number; body: T }> {
    const res = await fetch(`${baseUrl}${pathname}`, {
      ...init,
      headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) },
    });
    return { status: res.status, body: (await res.json()) as T };
  }

  /**
   * A friend's message reaches the engine through the transport-verified P2P path (sender = verified peer). The HTTP
   * message route no longer accepts a body `senderUserId` (Track 1: sender = authenticated request), so friend
   * traffic is simulated through the same in-process entry point P2P ingestion uses.
   */
  function postAsVerifiedPeer<T>(threadId: string, body: Record<string, unknown>): { status: number; body: T } {
    const result = postThreadMessage(srv.store, threadId, body as Parameters<typeof postThreadMessage>[2]);
    return { status: 200, body: JSON.parse(JSON.stringify(result)) as T };
  }

  it("1. Fresh empty workspace safety: posting '高危' / '居中' and CRUD ops with empty miniApps/docs/bots/threads causes 0 crashes", async () => {
    const emptyDir = fs.mkdtempSync(path.join(os.tmpdir(), "3pace-empty-ws-"));
    delete process.env.THREE_PACE_DEMO_SEED;
    const emptySrv = await startThreePaceServer({ port: 0, host: "127.0.0.1", dataDir: emptyDir });

    try {
      const onboard = await api<{ ok: boolean; threadId: string; assistantBotId: string }>(
        emptySrv.baseUrl,
        "/api/onboarding",
        {
          method: "POST",
          body: JSON.stringify({ myName: "Sen", assistant: { name: "Nova", avatarShape: "squircle", avatarColor: "teal" } }),
        },
      );
      expect(onboard.status).toBe(200);
      expect(onboard.body.ok).toBe(true);

      const snapBefore = (await api<AppBootstrapSnapshot>(emptySrv.baseUrl, "/api/bootstrap")).body;
      expect(snapBefore.miniApps).toHaveLength(0);
      expect(snapBefore.docs).toHaveLength(0);

      // Posting "高危" / "写后台" when miniApps is empty must NOT crash on snap.miniApps[0]!
      const dangerRes = await api<{ ok: boolean; botMessages: Message[] }>(
        emptySrv.baseUrl,
        `/api/threads/${onboard.body.threadId}/messages`,
        { method: "POST", body: JSON.stringify({ text: "请执行高危写后台结算写入" }) },
      );
      expect(dangerRes.status).toBe(200);
      expect(dangerRes.body.ok).toBe(true);
      expect(dangerRes.body.botMessages.length).toBeGreaterThan(0);

      // Posting "居中" when docs is empty (even with dangling contextCapsule) must NOT crash
      const centerRes = await api<{ ok: boolean; botMessages: Message[] }>(
        emptySrv.baseUrl,
        `/api/threads/${onboard.body.threadId}/messages`,
        {
          method: "POST",
          body: JSON.stringify({
            text: "请帮我把表格居中对齐",
            contextCapsule: { targetKind: "sheet", targetId: "doc_nonexistent", title: "空表" },
          }),
        },
      );
      expect(centerRes.status).toBe(200);
      expect(centerRes.body.ok).toBe(true);

      // Reset workspace so bots & threads are ALSO empty, then verify patchDoc / createRoutine / runRoutine / createActionCardAndNeedsYou never crash
      resetLocalWorkspace(emptySrv.store);
      const crud = handleEntityMutations(emptySrv.store);
      const createdDoc = crud.createDoc({ title: "孤立私密文档", kind: "doc", ownerId: "u_me" });
      const blockedPatch = crud.patchDoc(createdDoc.doc.id, { content: "外部修改", actorUserId: "fr_guest" });
      expect(blockedPatch.ok).toBe(false);

      const createdRtn = crud.createRoutine({ name: "空工作区巡检" });
      const ranRtn = crud.runRoutine(createdRtn.routine.id);
      expect(ranRtn.ok).toBe(true);

      emptySrv.store.mutate("empty_threads_card_test", (snap, helpers) => {
        snap.threads = [];
        const cardOut = createActionCardAndNeedsYou(snap, helpers, {
          threadId: "thr_missing",
          bot: {
            id: "bot_temp",
            name: "TempBot",
            title: "Temp",
            ownerId: "u_me",
            ownerName: "Sen",
            ownerDeviceName: "Mac",
            engine: "claude",
            model: "claude-opus-4-6",
            memoryGeneral: "",
            memoryOwnerPrivate: "",
            systemPrompt: "",
            callPolicy: {
              allowedCallers: [],
              allowChatAndRead: false,
              allowDocAndSheetWrite: false,
              allowShellExecution: false,
              allowMiniAppWrite: false,
              allowBrowserControl: false,
              exposeOwnerPrivateMemoryInGroups: false,
            },
            skillIds: [],
            busy: false,
            currentActivity: null,
            dmThreadId: "thr_bot_temp",
            createdAt: Date.now(),
          },
          kind: "permission_confirm",
          surface: "file_share",
          targetName: "孤立私密文档",
          actionSummary: "测试无会话时生成审批卡",
        });
        expect(cardOut.card.id).toBeTruthy();
        expect(cardOut.needsYou.threadId).toBe("thr_missing");
      });
    } finally {
      await emptySrv.close();
      fs.rmSync(emptyDir, { recursive: true, force: true });
    }
  });

  it("2. Engine 1 (BOT_CALL_POLICY): restricted Bot emits ActionCard (not 403), approved_always updates callPolicy with zero deadlocks, and shields memoryOwnerPrivate in groups", async () => {
    // Tighten bot_iris so allowChatAndRead is also false and fr_sam is not in allowedCallers
    await api(srv.baseUrl, "/api/bots/bot_iris", {
      method: "PATCH",
      body: JSON.stringify({
        callPolicy: {
          allowedCallers: ["fr_lena"],
          allowChatAndRead: false,
          allowDocAndSheetWrite: false,
          allowShellExecution: false,
          allowMiniAppWrite: false,
          allowBrowserControl: false,
          exposeOwnerPrivateMemoryInGroups: true, // Even if true on bot, settings.security.shieldPrivateMem shields it in groups!
        },
      }),
    });

    // External friend fr_sam calls bot_iris in chat -> HTTP 200 + ActionCard + NeedsYouItem (never 403)
    const blockedChat = postAsVerifiedPeer<{ ok: boolean; actionCard: ActionCardPayload }>("thr_bot_iris", {
      senderUserId: "fr_sam",
      senderName: "Sam",
      text: "@Iris 帮我检查下接口状态",
    });
    expect(blockedChat.status).toBe(200);
    expect(blockedChat.body.actionCard?.id).toBeTruthy();

    let snap = (await api<AppBootstrapSnapshot>(srv.baseUrl, "/api/bootstrap")).body;
    expect(snap.needsYou.some((n) => n.actionCardId === blockedChat.body.actionCard.id)).toBe(true);

    // Owner clicks "始终允许" (approved_always)
    const resolved = await api<{ ok: boolean; actionCard: ActionCardPayload }>(
      srv.baseUrl,
      `/api/action-cards/${blockedChat.body.actionCard.id}/resolve`,
      { method: "POST", body: JSON.stringify({ resolution: "approved_always" }) },
    );
    expect(resolved.status).toBe(200);
    expect(resolved.body.actionCard.status).toBe("approved_always");

    snap = (await api<AppBootstrapSnapshot>(srv.baseUrl, "/api/bootstrap")).body;
    const iris = snap.bots.find((b) => b.id === "bot_iris")!;
    expect(iris.callPolicy.allowedCallers).toContain("fr_sam");
    expect(iris.callPolicy.allowChatAndRead).toBe(true);
    expect(iris.busy).toBe(false);
    expect(iris.currentActivity).toBeNull();

    // Friend's NEXT chat call succeeds immediately with ZERO ActionCard deadlocks!
    const nextChat = postAsVerifiedPeer<{ ok: boolean; actionCard?: ActionCardPayload; botMessages: Message[] }>("thr_bot_iris", {
      senderUserId: "fr_sam",
      senderName: "Sam",
      text: "@Iris 现在可以正常对话了吗？",
    });
    expect(nextChat.status).toBe(200);
    expect(nextChat.body.actionCard).toBeUndefined();
    expect(nextChat.body.botMessages[0]?.kind).toBe("text");
    expect(nextChat.body.botMessages[0]?.text).toContain("Iris 收到");

    // Also verify BOT_CALL_POLICY via /api/tools/invoke (doc_write surface) unblocks cleanly on approved_always
    const sharedDoc = await api<{ doc: DocItem }>(srv.baseUrl, "/api/docs", {
      method: "POST",
      body: JSON.stringify({
        title: "Sam 协作笔记",
        kind: "doc",
        grants: [{ id: "g_sam", targetKind: "friend", targetId: "fr_sam", targetName: "Sam", access: "write" }],
      }),
    });
    const blockedWrite = trustedInvoke<{ ok: boolean; code: string; actionCard: ActionCardPayload }>({
      // the friend's identity comes from the server (the bot run's requester), never from an HTTP body
      tool: "doc_edit",
      botId: "bot_iris",
      callerUserId: "fr_sam",
      args: { docId: sharedDoc.body.doc.id, append: "第一段内容" },
    });
    expect(blockedWrite.status).toBe(200);
    expect(blockedWrite.body.ok).toBe(false);
    expect(blockedWrite.body.code).toBe("BOT_CALL_POLICY");

    await api(srv.baseUrl, `/api/action-cards/${blockedWrite.body.actionCard.id}/resolve`, {
      method: "POST",
      body: JSON.stringify({ resolution: "approved_always" }),
    });

    const unblockedWrite = trustedInvoke<{ ok: boolean; status: string }>({
        tool: "doc_edit",
        botId: "bot_iris",
        callerUserId: "fr_sam",
        args: { docId: sharedDoc.body.doc.id, append: "授权后成功写入" },
    });
    expect(unblockedWrite.status).toBe(200);
    expect(unblockedWrite.body.ok).toBe(true);
    expect(unblockedWrite.body.status).toBe("executed");

    // Verify private memory shielding in groups + settings/vault/MCP injection in buildSystemContext
    saveUserSettings(srv.store, {
      profile: { aboutMe: "我是跨境清算架构负责人，偏好精炼中文结论。" },
      security: { shieldPrivateMem: true },
    });
    upsertVaultKey(srv.store.dataDir, { name: "DBS_CORP_API_SECRET", value: "sk-live-never-leak-778899" });

    const freshSnap = srv.store.getSnapshot();
    const simon = freshSnap.bots.find((b) => b.id === "bot_simon")!;
    const permInGroup = checkBotCallPermission({
      bot: simon,
      callerUserId: "fr_sam",
      projectId: "proj_ops",
      surface: "chat",
      isMultiPersonGroup: true,
      shieldPrivateMem: true,
    });
    expect(permInGroup.effectiveMemory?.ownerPrivate).toBeNull();

    const groupSysCtx = buildSystemContext(freshSnap, "thr_grp_ops", simon, true, null, srv.store);
    expect(groupSysCtx).not.toContain("sk-simon-private-vault-9012");
    expect(groupSysCtx).toContain("[About the User (Demo User)]");
    expect(groupSysCtx).toContain("跨境清算架构负责人");
    expect(groupSysCtx).toContain("SQLite Ledger MCP");
    expect(groupSysCtx).toContain("DBS_CORP_API_SECRET");
    expect(groupSysCtx).not.toContain("sk-live-never-leak-778899");

    const dmSysCtx = buildSystemContext(freshSnap, "thr_bot_simon", simon, false, null, srv.store);
    expect(dmSysCtx).toContain("sk-simon-private-vault-9012");
  });

  it("3. Engine 2 (PROJECT_CONTENT_POLICY): member using OWN Bot in restricted Project emits ActionCard; approved_always updates project.contentPolicy and unblocks writes", async () => {
    const createdSheet = await api<{ doc: DocItem }>(srv.baseUrl, "/api/docs", {
      method: "POST",
      body: JSON.stringify({ title: "Rhythm 硬件BOM表", kind: "sheet", projectId: "proj_rhythm" }),
    });
    const sheetId = createdSheet.body.doc.id;

    // Owner u_me using their OWN bot (bot_alex) in proj_rhythm (allowMemberSheetWrite=false)
    const blockedInvoke = await api<{ ok: boolean; code: string; actionCard: ActionCardPayload }>(
      srv.baseUrl,
      "/api/tools/invoke",
      {
        method: "POST",
        body: JSON.stringify({
          tool: "sheet_ops",
          botId: "bot_alex",
          callerUserId: "u_me",
          projectId: "proj_rhythm",
          args: { docId: sheetId, align: "center" },
        }),
      },
    );
    expect(blockedInvoke.status).toBe(200);
    expect(blockedInvoke.body.ok).toBe(false);
    expect(blockedInvoke.body.code).toBe("PROJECT_CONTENT_POLICY");

    // Resolve with approved_always -> flips proj_rhythm.contentPolicy.allowMemberSheetWrite = true
    const resolveRes = await api<{ ok: boolean }>(
      srv.baseUrl,
      `/api/action-cards/${blockedInvoke.body.actionCard.id}/resolve`,
      { method: "POST", body: JSON.stringify({ resolution: "approved_always" }) },
    );
    expect(resolveRes.status).toBe(200);

    const snap = (await api<AppBootstrapSnapshot>(srv.baseUrl, "/api/bootstrap")).body;
    const rhythm = snap.projects.find((p) => p.id === "proj_rhythm")!;
    expect(rhythm.contentPolicy.allowMemberSheetWrite).toBe(true);

    // Subsequent sheet write in proj_rhythm succeeds immediately without another ActionCard!
    const secondInvoke = await api<{ ok: boolean; status: string; data: { reviewDiff: ReviewDiffItem } }>(
      srv.baseUrl,
      "/api/tools/invoke",
      {
        method: "POST",
        body: JSON.stringify({
          tool: "sheet_ops",
          botId: "bot_alex",
          callerUserId: "u_me",
          projectId: "proj_rhythm",
          args: { docId: sheetId, align: "center" },
        }),
      },
    );
    expect(secondInvoke.status).toBe(200);
    expect(secondInvoke.body.ok).toBe(true);
    expect(secondInvoke.body.status).toBe("executed");
    expect(secondInvoke.body.data.reviewDiff.id).toBeTruthy();

    // Also verify doc_edit via PATCH /api/docs/:docId when allowMemberDocEdit=false
    await api(srv.baseUrl, "/api/projects/proj_rhythm", {
      method: "PATCH",
      body: JSON.stringify({ contentPolicy: { allowMemberDocEdit: false } }),
    });
    const createdDoc = await api<{ doc: DocItem }>(srv.baseUrl, "/api/docs", {
      method: "POST",
      body: JSON.stringify({ title: "Rhythm DSP 规范", kind: "doc", projectId: "proj_rhythm", content: "v1" }),
    });
    const blockedPatch = await api<{ ok: boolean; status: string; actionCard: ActionCardPayload }>(
      srv.baseUrl,
      `/api/docs/${createdDoc.body.doc.id}`,
      {
        method: "PATCH",
        body: JSON.stringify({ content: "v2", actorUserId: "u_me", botId: "bot_alex" }),
      },
    );
    expect(blockedPatch.body.ok).toBe(false);
    expect(blockedPatch.body.status).toBe("confirmation_required");

    await api(srv.baseUrl, `/api/action-cards/${blockedPatch.body.actionCard.id}/resolve`, {
      method: "POST",
      body: JSON.stringify({ resolution: "approved_always" }),
    });

    const succeededPatch = await api<{ ok: boolean; doc: DocItem }>(
      srv.baseUrl,
      `/api/docs/${createdDoc.body.doc.id}`,
      {
        method: "PATCH",
        body: JSON.stringify({ content: "v2-approved", actorUserId: "u_me", botId: "bot_alex" }),
      },
    );
    expect(succeededPatch.body.ok).toBe(true);
    expect(succeededPatch.body.doc.content).toBe("v2-approved");
  });

  it("4. Engine 3 (FILE_ACCESS_REQUIRED): read-only Sheet & private Doc emit ActionCard; resolving grants access and auto-executes deferred sheet center with revertable ReviewDiff", async () => {
    // Create a Sheet where friend Lena only has read-only ("read") access and initial cells are left-aligned
    const sheetRes = await api<{ doc: DocItem }>(srv.baseUrl, "/api/docs", {
      method: "POST",
      body: JSON.stringify({
        title: "Q4 渠道私密分成表",
        kind: "sheet",
        grants: [{ id: "g_lena_ro", targetKind: "friend", targetId: "fr_lena", targetName: "Lena", access: "read" }],
        sheets: [
          {
            id: "tab_q4",
            title: "Q4",
            frozenRows: 1,
            frozenCols: 0,
            colWidths: {},
            rows: [
              [{ raw: "渠道", align: "left" }, { raw: "分成", align: "left" }],
              [{ raw: "SG-FAST", align: "left" }, { raw: "12500", align: "right" }],
            ],
          },
        ],
      }),
    });
    const sheetId = sheetRes.body.doc.id;

    // Lena asks in chat to center the read-only sheet -> emits ActionCard (FILE_ACCESS_REQUIRED)
    const msgBlocked = postAsVerifiedPeer<{ ok: boolean; actionCard: ActionCardPayload; reviewDiff: ReviewDiffItem | null }>(
      "thr_grp_3pace_dev",
      {
        senderUserId: "fr_lena",
        senderName: "Lena",
        text: "@Iris 请帮我把这张表全部居中对齐",
        contextCapsule: { targetKind: "sheet", targetId: sheetId, title: "Q4 渠道私密分成表", selectionLabel: "A1:B2" },
      },
    );
    expect(msgBlocked.status).toBe(200);
    expect(msgBlocked.body.reviewDiff).toBeNull();
    expect(msgBlocked.body.actionCard.id).toBeTruthy();

    // Resolving ActionCard with approved_always upgrades Lena's grant to "write" AND auto-runs applySheetCenterAndOps!
    const cardResolved = await api<{
      ok: boolean;
      actionCard: ActionCardPayload;
      reviewDiff: ReviewDiffItem;
    }>(srv.baseUrl, `/api/action-cards/${msgBlocked.body.actionCard.id}/resolve`, {
      method: "POST",
      body: JSON.stringify({ resolution: "approved_always" }),
    });
    expect(cardResolved.status).toBe(200);
    expect(cardResolved.body.reviewDiff?.id).toBeTruthy();

    let snap = (await api<AppBootstrapSnapshot>(srv.baseUrl, "/api/bootstrap")).body;
    let updatedSheet = snap.docs.find((d) => d.id === sheetId)!;
    expect(updatedSheet.visibility).toBe("shared");
    expect(updatedSheet.grants.some((g) => g.targetId === "fr_lena" && g.access === "write")).toBe(true);
    for (const row of updatedSheet.sheets![0]!.rows) {
      for (const cell of row) expect(cell.align).toBe("center");
    }

    // Reverting the generated ReviewDiff restores exact original cell alignments ("left" / "right")
    const revRes = await api<{ ok: boolean; doc: DocItem }>(
      srv.baseUrl,
      `/api/reviews/${cardResolved.body.reviewDiff.id}/resolve`,
      { method: "POST", body: JSON.stringify({ action: "revert" }) },
    );
    expect(revRes.status).toBe(200);
    expect(revRes.body.ok).toBe(true);

    snap = (await api<AppBootstrapSnapshot>(srv.baseUrl, "/api/bootstrap")).body;
    updatedSheet = snap.docs.find((d) => d.id === sheetId)!;
    expect(updatedSheet.sheets?.[0]?.rows[0]?.[0]?.align).toBe("left");
    expect(updatedSheet.sheets?.[0]?.rows[1]?.[1]?.align).toBe("right");

    // Private Doc + approved_once also grants access so Lena's edit succeeds
    const privDoc = await api<{ doc: DocItem }>(srv.baseUrl, "/api/docs", {
      method: "POST",
      body: JSON.stringify({ title: "内部审计草稿", kind: "doc", content: "初始段落" }),
    });
    const privBlocked = trustedInvoke<{ ok: boolean; code: string; actionCard: ActionCardPayload }>({
      // the friend's identity comes from the server (the bot run's requester), never from an HTTP body
      tool: "doc_edit",
      botId: "bot_iris",
      callerUserId: "fr_lena",
      args: { docId: privDoc.body.doc.id, append: "补充审计结论" },
    });
    expect(privBlocked.body.code).toBe("FILE_ACCESS_REQUIRED");

    await api(srv.baseUrl, `/api/action-cards/${privBlocked.body.actionCard.id}/resolve`, {
      method: "POST",
      body: JSON.stringify({ resolution: "approved_once" }),
    });

    const privEditOk = trustedInvoke<{ ok: boolean; data: { doc: DocItem } }>({
        tool: "doc_edit",
        botId: "bot_iris",
        callerUserId: "fr_lena",
        args: { docId: privDoc.body.doc.id, append: "补充审计结论" },
    });
    expect(privEditOk.body.ok).toBe(true);
    expect(privEditOk.body.data.doc.content).toContain("补充审计结论");
  });

  it("5. Mini-App DOM policy: read_page & read-only eval are NEVER blocked; mutating Delete/Pay click emits ActionCard; approved_always unblocks mini-app writes", async () => {
    // 1. mini_app.read_page is NEVER blocked (HTTP 200, ok: true)
    const readPageRes = invokeRegisteredTool(srv.store, {
      tool: "mini_app.read_page",
      botId: "bot_simon",
      threadId: "thr_grp_ops",
      args: { appId: "app_management" },
    });
    expect(readPageRes.ok).toBe(true);
    expect(readPageRes.status).toBe("executed");

    // 2. Read-only mini_app.eval is NEVER blocked
    const roEvalRes = await api<{ ok: boolean; status: string }>(srv.baseUrl, "/api/tools/invoke", {
      method: "POST",
      body: JSON.stringify({
        tool: "mini_app.eval",
        botId: "bot_simon",
        threadId: "thr_grp_ops",
        args: { appId: "app_management", script: "document.querySelectorAll('.settlement-row').length" },
      }),
    });
    expect(roEvalRes.status).toBe(200);
    expect(roEvalRes.body.ok).toBe(true);
    expect(roEvalRes.body.status).toBe("executed");

    // Direct evaluateMiniAppDomPolicy verification
    srv.store.mutate("direct_dom_policy_check", (snap, helpers) => {
      const app = snap.miniApps.find((a) => a.id === "app_management")!;
      const bot = snap.bots.find((b) => b.id === "bot_simon")!;
      const ro = evaluateMiniAppDomPolicy(snap, helpers, {
        app,
        bot,
        threadId: "thr_grp_ops",
        cmd: { action: "eval", script: "document.querySelectorAll('table tr').length" },
      });
      expect(ro.allowed).toBe(true);
      expect(ro.readOnly).toBe(true);
    });

    // 3. Mutating click (Delete / Pay) emits ActionCard + NeedsYouItem instead of silent 403
    const deleteClick = await api<{
      ok: boolean;
      status: string;
      code: string;
      actionCard: ActionCardPayload;
    }>(srv.baseUrl, "/api/tools/invoke", {
      method: "POST",
      body: JSON.stringify({
        tool: "mini_app.click",
        botId: "bot_simon",
        threadId: "thr_grp_ops",
        args: { appId: "app_management", selector: "#btn-pay-delete", label: "Confirm Pay & Delete Batch" },
      }),
    });
    expect(deleteClick.status).toBe(200);
    expect(deleteClick.body.ok).toBe(false);
    expect(deleteClick.body.status).toBe("confirmation_required");
    expect(deleteClick.body.code).toBe("MINI_APP_CONFIRM_REQUIRED");
    expect(deleteClick.body.actionCard.id).toBeTruthy();

    // Resolving mini_app card with approved_always updates both app.writeRequiresConfirmCard=false and bot.callPolicy.allowMiniAppWrite=true
    await api(srv.baseUrl, `/api/action-cards/${deleteClick.body.actionCard.id}/resolve`, {
      method: "POST",
      body: JSON.stringify({ resolution: "approved_always" }),
    });

    const snap = (await api<AppBootstrapSnapshot>(srv.baseUrl, "/api/bootstrap")).body;
    expect(snap.miniApps.find((a) => a.id === "app_management")?.writeRequiresConfirmCard).toBe(false);
    expect(snap.bots.find((b) => b.id === "bot_simon")?.callPolicy.allowMiniAppWrite).toBe(true);
    expect(snap.taskLines[0]?.status).toBe("done");

    // Subsequent mini_app_write_with_card now executes immediately without getting stuck!
    const writeAfterAlways = await api<{ ok: boolean; status: string }>(srv.baseUrl, "/api/tools/invoke", {
      method: "POST",
      body: JSON.stringify({
        tool: "mini_app_write_with_card",
        botId: "bot_simon",
        threadId: "thr_grp_ops",
        args: { appId: "app_management", actionSummary: "写入后续批次" },
      }),
    });
    expect(writeAfterAlways.body.ok).toBe(true);
    expect(writeAfterAlways.body.status).toBe("executed");
  });

  it("6. AI Runner Stop, Soft-Steer, fallbackModel, and anti-hang watchdog always reset bot.busy to false", async () => {
    const events: ServerEvent[] = [];
    const unsubscribe = srv.store.subscribe((evt) => events.push(evt));

    const makeUserMsg = (threadId: string, text: string): Message => ({
      id: `u_${Math.random().toString(36).slice(2, 8)}`,
      threadId,
      role: "user",
      senderUserId: "u_me",
      senderName: "Demo User",
      kind: "text",
      text,
      createdAt: Date.now(),
    });

    const waitForStreamDone = (messageId: string, timeoutMs = 2000): Promise<Extract<ServerEvent, { type: "stream_done" }>> =>
      new Promise((resolve, reject) => {
        const existing = events.find(
          (e): e is Extract<ServerEvent, { type: "stream_done" }> => e.type === "stream_done" && e.messageId === messageId,
        );
        if (existing) return resolve(existing);
        const timer = setTimeout(() => {
          unsub();
          reject(new Error(`Timed out waiting for stream_done on ${messageId}`));
        }, timeoutMs);
        const unsub = srv.store.subscribe((evt) => {
          if (evt.type === "stream_done" && evt.messageId === messageId) {
            clearTimeout(timer);
            unsub();
            resolve(evt);
          }
        });
      });

    try {
      const botSimon = srv.store.getSnapshot().bots.find((b) => b.id === "bot_simon")!;

      // (A) Stop mid-stream -> bot.busy becomes false, fallback text written, stream_done broadcast
      const placeholderStop = startThreadAiRun(srv.store, {
        threadId: "thr_bot_simon",
        bot: botSimon,
        userMsg: makeUserMsg("thr_bot_simon", "长耗时分析任务"),
        isGroup: false,
        customRunner: ({ signal, onDelta }) =>
          new Promise((resolve) => {
            onDelta("正在拉取第一批流水…");
            signal.addEventListener("abort", () => resolve(""), { once: true });
          }),
      });
      expect(srv.store.getSnapshot().bots.find((b) => b.id === "bot_simon")?.busy).toBe(true);

      const stopRes = stopThreadAiRun(srv.store, "thr_bot_simon");
      expect(stopRes.stopped).toBe(true);
      await waitForStreamDone(placeholderStop.id);

      let snap = srv.store.getSnapshot();
      expect(snap.bots.find((b) => b.id === "bot_simon")?.busy).toBe(false);
      expect(snap.bots.find((b) => b.id === "bot_simon")?.currentActivity).toBeNull();
      const stoppedMsg = snap.messagesByThread.thr_bot_simon?.find((m) => m.id === placeholderStop.id);
      // v0.6.0 stop note format: "> ⏹ 已手动停止（已完成 N 项操作 · 耗时 Xs）"
      expect(stoppedMsg?.text).toMatch(/⏹ 已手动停止（已完成 0 项操作 · 耗时 \d+s）/);

      // (B) Soft-Steer mid-stream -> steers first run, merges prompt for second run, ends with bot.busy === false
      let releaseFirst = () => {};
      let firstRunStreaming = false;
      const placeholder1 = startThreadAiRun(srv.store, {
        threadId: "thr_bot_iris",
        bot: snap.bots.find((b) => b.id === "bot_iris")!,
        userMsg: makeUserMsg("thr_bot_iris", "先按方案 A 起草架构"),
        isGroup: false,
        customRunner: ({ onDelta }) =>
          new Promise((resolve) => {
            onDelta("方案 A 初稿第一段");
            firstRunStreaming = true;
            releaseFirst = () => resolve("方案 A 完整版");
          }),
      });
      // The model is invoked asynchronously (after pre-run checks such as the live-email capability probe),
      // so wait until the first run is actually mid-stream before steering it.
      for (let i = 0; i < 200 && !firstRunStreaming; i += 1) {
        await new Promise((r) => setTimeout(r, 10));
      }
      expect(firstRunStreaming).toBe(true);

      let capturedMergedPrompt = "";
      const placeholder2 = startThreadAiRun(srv.store, {
        threadId: "thr_bot_iris",
        bot: snap.bots.find((b) => b.id === "bot_iris")!,
        userMsg: makeUserMsg("thr_bot_iris", "改用方案 B，只保留核心结论"),
        isGroup: false,
        customRunner: async ({ userPrompt, onDelta }) => {
          capturedMergedPrompt = userPrompt;
          onDelta("方案 B 精简结论已完成。");
          return "方案 B 精简结论已完成。";
        },
      });
      releaseFirst();
      await waitForStreamDone(placeholder1.id);
      await waitForStreamDone(placeholder2.id);

      expect(capturedMergedPrompt).toContain("[Partial Draft Before Steering]");
      expect(capturedMergedPrompt).toContain("方案 A 初稿第一段");
      expect(capturedMergedPrompt).toContain("[User Soft-Steer Interruption]");
      expect(capturedMergedPrompt).toContain("改用方案 B");

      snap = srv.store.getSnapshot();
      expect(snap.bots.find((b) => b.id === "bot_iris")?.busy).toBe(false);
      expect(snap.bots.find((b) => b.id === "bot_iris")?.currentActivity).toBeNull();
      expect(snap.messagesByThread.thr_bot_iris?.find((m) => m.id === placeholder1.id)?.text).toContain("已根据你的新指令调整方向");
      expect(snap.messagesByThread.thr_bot_iris?.find((m) => m.id === placeholder2.id)?.text).toBe("方案 B 精简结论已完成。");

      // (C) Crash/Error + Watchdog Timeout (even if promise ignores AbortSignal!) -> bot.busy ALWAYS resets to false
      const placeholderErr = startThreadAiRun(srv.store, {
        threadId: "thr_bot_alex",
        bot: snap.bots.find((b) => b.id === "bot_alex")!,
        userMsg: makeUserMsg("thr_bot_alex", "触发异常测试"),
        isGroup: false,
        customRunner: async () => {
          throw new Error("模拟底层进程崩溃");
        },
      });
      await waitForStreamDone(placeholderErr.id);
      snap = srv.store.getSnapshot();
      expect(snap.bots.find((b) => b.id === "bot_alex")?.busy).toBe(false);
      expect(snap.messagesByThread.thr_bot_alex?.find((m) => m.id === placeholderErr.id)?.text).toContain("模拟底层进程崩溃");

      const placeholderHung = startThreadAiRun(srv.store, {
        threadId: "thr_bot_mingo",
        bot: snap.bots.find((b) => b.id === "bot_mingo")!,
        userMsg: makeUserMsg("thr_bot_mingo", "模拟死锁不响应 AbortSignal"),
        isGroup: false,
        timeoutMs: 60,
        customRunner: () => new Promise<string>(() => { /* never resolves */ }),
      });
      await waitForStreamDone(placeholderHung.id, 1500);
      snap = srv.store.getSnapshot();
      expect(snap.bots.find((b) => b.id === "bot_mingo")?.busy).toBe(false);
      expect(snap.bots.find((b) => b.id === "bot_mingo")?.currentActivity).toBeNull();
      expect(snap.messagesByThread.thr_bot_mingo?.find((m) => m.id === placeholderHung.id)?.text).toContain("响应超时");

      // (D) settings.ai.fallbackModel respected when primary model fails
      const requestedModels: string[] = [];
      const mockOpenAi = http.createServer(async (req, res) => {
        const chunks: Buffer[] = [];
        for await (const c of req) chunks.push(Buffer.from(c));
        const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8")) as { model: string };
        requestedModels.push(parsed.model);
        if (parsed.model === "gpt-primary-broken") {
          res.writeHead(500, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: "model overloaded" }));
          return;
        }
        res.writeHead(200, { "Content-Type": "text/event-stream" });
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: `Fallback(${parsed.model}) OK` } }] })}\n\n`);
        res.write("data: [DONE]\n\n");
        res.end();
      });
      await new Promise<void>((r) => mockOpenAi.listen(0, "127.0.0.1", () => r()));
      const mockPort = (mockOpenAi.address() as AddressInfo).port;

      try {
        saveEngineConfig(srv.store.dataDir, {
          engine: "openai",
          apiKey: "sk-mock-key",
          baseUrl: `http://127.0.0.1:${mockPort}/v1`,
          defaultModel: "gpt-primary-broken",
        });
        saveUserSettings(srv.store, { ai: { fallbackModel: "gpt-4.1-mini-fallback" } });

        const openAiBot = {
          ...botSimon,
          engine: "openai" as const,
          model: "gpt-primary-broken",
        };
        const out = await runSinglePrompt(srv.store, {
          bot: openAiBot,
          systemContext: "You are a test bot.",
          userPrompt: "Ping fallback",
        });
        expect(requestedModels).toEqual(["gpt-primary-broken", "gpt-4.1-mini-fallback"]);
        expect(out).toBe("Fallback(gpt-4.1-mini-fallback) OK");
      } finally {
        await new Promise<void>((r) => mockOpenAi.close(() => r()));
      }
    } finally {
      unsubscribe();
    }
  });
});
