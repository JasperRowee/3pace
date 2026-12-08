import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { DocItem, Friend, InboxItem } from "@3pace/shared";
import { afterEach, describe, expect, it } from "vitest";
import { ThreePaceStore } from "../db.ts";
import { handleAssetAndStudioMutations } from "../crud-studio.ts";
import { upsertIncomingDocIntoSnapshot } from "../p2p/sync.ts";
import { handleExtendedGetRoute, handleExtendedMutationRoute } from "../routes-ext.ts";
import {
  DEFAULT_ASSISTANT_HEARTBEAT_CONFIG,
  evaluateExternalEmailSignal,
  runAssistantHeartbeatOnce,
  saveAssistantHeartbeatConfig,
} from "../runtime/assistant-heartbeat.ts";
import { createScriptRoutine, listScriptRoutines, runScriptRoutine } from "../runtime/script-routines.ts";
import { TOOL_DESCRIPTORS, invokeRegisteredTool, invokeRenderPdfTemplateAsync } from "../tool-registry.ts";

function simpleMatchPath(pathname: string, pattern: string): Record<string, string> | null {
  const pathParts = pathname.split("/").filter(Boolean);
  const patParts = pattern.split("/").filter(Boolean);
  if (pathParts.length !== patParts.length) return null;
  const params: Record<string, string> = {};
  for (let i = 0; i < patParts.length; i += 1) {
    const pp = patParts[i]!;
    const actual = pathParts[i]!;
    if (pp.startsWith(":")) {
      params[pp.slice(1)] = actual;
    } else if (pp !== actual) {
      return null;
    }
  }
  return params;
}

const tempDirs: string[] = [];
const stores: ThreePaceStore[] = [];

function createTempStore(): { store: ThreePaceStore; dataDir: string } {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "3pace-track1-"));
  tempDirs.push(dataDir);
  const store = new ThreePaceStore(dataDir);
  stores.push(store);
  return { store, dataDir };
}

afterEach(() => {
  while (stores.length > 0) {
    const s = stores.pop();
    try {
      s?.close();
    } catch {
      // ignore
    }
  }
  while (tempDirs.length > 0) {
    const d = tempDirs.pop();
    if (d) {
      try {
        fs.rmSync(d, { recursive: true, force: true });
      } catch {
        // ignore
      }
    }
  }
});

describe("Track 1 wave: P2P sharedByName fix, mailbox batch suppression, render_pdf_template", () => {
  it("1a. P2P sync never stamps sharedByName/sharedByFriendId onto a doc owned by me", () => {
    const { store } = createTempStore();
    const now = Date.now();
    const billFriend: Friend = {
      id: "fr_bill",
      name: "Bill Gates",
      irohNodeId: "iroh://bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
      status: "online",
      dmThreadId: "th_fr_bill",
      addedAt: now - 10_000,
    };

    const snap = store.getSnapshot();
    snap.friends.push(billFriend);
    const myDoc: DocItem = {
      id: "doc_my_invoice_tpl",
      title: "My Invoice Template",
      kind: "pdf_template",
      ownerId: "me",
      ownerName: snap.me.name,
      isRemoteShared: false,
      projectId: null,
      groupId: null,
      visibility: "shared",
      grants: [
        {
          id: "gr_bill_edit",
          targetKind: "friend",
          targetId: billFriend.id,
          targetName: billFriend.name,
          access: "write",
        },
      ],
      content: "# v1",
      createdBy: "person",
      createdAt: now - 5_000,
      updatedAt: now - 5_000,
      // Simulate a previously corrupted echo label to verify it gets stripped
      sharedByName: "Bill Gates",
      sharedByFriendId: billFriend.id,
    };
    snap.docs.unshift(myDoc);

    const updated = upsertIncomingDocIntoSnapshot(
      snap,
      {
        id: myDoc.id,
        title: "My Invoice Template (edited by Bill)",
        kind: "pdf_template",
        content: "# v2 from collaborator",
        updatedAt: now,
        visibility: "shared",
      },
      null,
      null,
      now,
      {
        senderFriend: billFriend,
        senderRawNodeId: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
      },
    );

    expect(updated).not.toBeNull();
    expect(updated?.content).toBe("# v2 from collaborator");
    expect(updated?.ownerId).toBe("me");
    expect(updated?.sharedByName).toBeUndefined();
    expect(updated?.sharedByFriendId).toBeUndefined();
  });

  it("1b. Store startup cleanup strips sharedByName on ownerId==='me' docs and fixes empty pdfUrl docs to kind==='pdf'", () => {
    const { store, dataDir } = createTempStore();
    const now = Date.now();

    store.mutate("seed_corrupted_docs", (snap) => {
      snap.docs.push(
        {
          id: "doc_owned_corrupt",
          title: "Local Owned Doc",
          kind: "doc",
          ownerId: "me",
          ownerName: snap.me.name,
          grants: [],
          sharedByName: "Bill Gates",
          sharedByFriendId: "fr_bill",
          projectId: null,
          groupId: null,
          visibility: "shared",
          content: "hello",
          createdBy: "person",
          createdAt: now,
          updatedAt: now,
        },
        {
          id: "doc_01a1adda",
          title: "Bit2Go-Invoice-Templates-4Pages.pdf",
          kind: "doc",
          ownerId: "me",
          ownerName: snap.me.name,
          grants: [],
          pdfUrl: "/api/attachments/att_123/Bit2Go-Invoice-Templates-4Pages.pdf",
          projectId: null,
          groupId: null,
          visibility: "private",
          content: "   ",
          createdBy: "person",
          createdAt: now,
          updatedAt: now,
        },
      );
    });

    // Re-open store from disk to exercise boot normalization
    store.close();
    const reopened = new ThreePaceStore(dataDir);
    stores.push(reopened);

    const snap = reopened.getSnapshot();
    const cleanedOwned = snap.docs.find((d) => d.id === "doc_owned_corrupt");
    expect(cleanedOwned).toBeDefined();
    expect(cleanedOwned?.sharedByName).toBeUndefined();
    expect(cleanedOwned?.sharedByFriendId).toBeUndefined();

    const fixedPdf = snap.docs.find((d) => d.id === "doc_01a1adda");
    expect(fixedPdf).toBeDefined();
    expect(fixedPdf?.kind).toBe("pdf");
  });

  it("2. POST /api/inbox/:id/feedback with 'less' batch-suppresses matching mailbox items", async () => {
    const { store } = createTempStore();
    const now = Date.now();

    store.mutate("seed_mailbox_items", (snap) => {
      snap.inbox = [
        {
          id: "hb_mail_1",
          kind: "assistant_brief",
          bucket: "mailbox",
          sourceChannel: "gmail",
          title: "Weekly Promo Newsletter",
          body: "Sale #1",
          fromNodeId: "local",
          fromName: "Acme Marketing",
          status: "info",
          read: false,
          createdAt: now - 4000,
        },
        {
          id: "hb_mail_2",
          kind: "assistant_brief",
          bucket: "mailbox",
          sourceChannel: "gmail",
          title: "Another Promo",
          body: "Sale #2",
          fromNodeId: "local",
          fromName: "  acme   marketing ",
          status: "info",
          read: false,
          createdAt: now - 3000,
        },
        {
          id: "hb_mail_3",
          kind: "assistant_brief",
          bucket: "mailbox",
          sourceChannel: "gmail",
          title: "  weekly promo   newsletter ",
          body: "Sale #3",
          fromNodeId: "local",
          fromName: "Different Sender",
          status: "info",
          read: false,
          createdAt: now - 2000,
        },
        {
          id: "hb_mail_4",
          kind: "assistant_brief",
          bucket: "mailbox",
          sourceChannel: "gmail",
          title: "Important Invoice",
          body: "Invoice #99",
          fromNodeId: "local",
          fromName: "Finance Team",
          status: "info",
          read: false,
          createdAt: now - 1000,
        },
        {
          id: "inb_5",
          kind: "approval",
          bucket: "reminders",
          title: "Weekly Promo Newsletter",
          body: "Pending approval",
          fromNodeId: "local",
          fromName: "Acme Marketing",
          status: "pending",
          read: false,
          createdAt: now - 500,
        },
      ] as unknown as InboxItem[];
    });

    const res = await handleExtendedMutationRoute(
      store,
      undefined,
      "POST",
      "/api/inbox/hb_mail_1/feedback",
      { feedback: "less" },
      simpleMatchPath,
    );

    expect(res.handled).toBe(true);
    expect(res.status).toBe(200);
    const payload = res.payload as {
      ok: boolean;
      affectedCount: number;
      item: InboxItem;
      ruleText: string;
    };
    expect(payload.ok).toBe(true);
    expect(payload.affectedCount).toBe(3);
    expect(payload.item.feedback).toBe("less");
    expect(payload.item.read).toBe(true);

    const inbox = store.getSnapshot().inbox ?? [];
    expect(inbox.find((i) => i.id === "hb_mail_1")?.feedback).toBe("less");
    expect(inbox.find((i) => i.id === "hb_mail_2")?.feedback).toBe("less");
    expect(inbox.find((i) => i.id === "hb_mail_2")?.read).toBe(true);
    expect(inbox.find((i) => i.id === "hb_mail_3")?.feedback).toBe("less");
    expect(inbox.find((i) => i.id === "hb_mail_3")?.read).toBe(true);
    // Unrelated mailbox item untouched
    expect(inbox.find((i) => i.id === "hb_mail_4")?.feedback).toBeUndefined();
    expect(inbox.find((i) => i.id === "hb_mail_4")?.read).toBe(false);
    // Reminders item untouched
    expect(inbox.find((i) => i.id === "inb_5")?.feedback).toBeUndefined();

    // Verify "always" feedback updates target cleanly
    const alwaysRes = await handleExtendedMutationRoute(
      store,
      undefined,
      "POST",
      "/api/inbox/hb_mail_4/feedback",
      { feedback: "always" },
      simpleMatchPath,
    );
    expect(alwaysRes.status).toBe(200);
    expect((alwaysRes.payload as { item: InboxItem }).item.feedback).toBe("always");
    expect(store.getSnapshot().inbox?.find((i) => i.id === "hb_mail_4")?.feedback).toBe("always");
  });

  it("3. render_pdf_template resolves multi-page template by pageName, applies overrides, renders PDF/fallback, and posts attachment to thread", async () => {
    expect(TOOL_DESCRIPTORS.some((t) => t.name === "render_pdf_template")).toBe(true);

    const { store } = createTempStore();
    const now = Date.now();
    const targetThreadId = "th_bot_pdf_test";
    const botId = "bot_pdf_tester";

    store.mutate("seed_bot_and_thread", (snap) => {
      if (!snap.threads.some((t) => t.id === targetThreadId)) {
        snap.threads.push({
          id: targetThreadId,
          kind: "bot_dm",
          title: "Celine",
          targetId: botId,
          projectId: null,
          unreadCount: 0,
          pinned: false,
          hidden: false,
          lastMessagePreview: "",
          lastMessageAt: now,
        });
      }
      if (!snap.bots.some((b) => b.id === botId)) {
        snap.bots.push({
          id: botId,
          name: "Celine",
          role: "Assistant",
          engine: "claude",
          model: "claude-sonnet-4-6",
          ownerId: snap.me.id,
          dmThreadId: targetThreadId,
          access: "all",
          callPolicy: {
            mode: "allow_all",
            allowedUserIds: [],
            allowedProjectIds: [],
            exposeOwnerPrivateMemoryInGroups: false,
          },
          memoryGeneral: "",
          memoryPrivate: "",
          systemPrompt: "",
          skillIds: [],
          projectIds: [],
          allowOsControl: false,
          allowBrowser: false,
          createdAt: now,
        } as unknown as (typeof snap.bots)[number]);
      }
      snap.messagesByThread[targetThreadId] ??= [];
    });

    const multiPageTemplate = {
      activePageId: "p_setup",
      pages: [
        {
          id: "p_setup",
          name: "白标设置",
          data: {
            version: 1,
            preset: "invoice",
            landscape: false,
            currency: "USD",
            taxRate: 0,
            docTitle: "白标设置发票",
            docSubtitle: "WHITE-LABEL SETUP INVOICE",
            docNo: "INV-SETUP-001",
            issueDate: "2026-01-01",
            dueDate: "2026-01-15",
            issuerName: "Bit2Go Ltd.",
            issuerMeta: "billing@bit2go.io",
            recipientName: "Default Client",
            recipientMeta: "client@example.com",
            items: [{ id: "it-1", name: "White-label Setup Fee", spec: "One-time", qty: 1, unitPrice: 5000 }],
            summaryText: "",
            notes: "Wire transfer only.",
            signatureLeftLabel: "Issuer",
            signatureRightLabel: "Client",
          },
        },
        {
          id: "p_renew",
          name: "白标续费",
          data: {
            version: 1,
            preset: "invoice",
            landscape: false,
            currency: "USD",
            taxRate: 0,
            docTitle: "白标年度续费发票",
            docSubtitle: "WHITE-LABEL RENEWAL INVOICE",
            docNo: "INV-RENEW-001",
            issueDate: "2026-01-01",
            dueDate: "2026-01-15",
            issuerName: "Bit2Go Ltd.",
            issuerMeta: "billing@bit2go.io",
            recipientName: "Default Client",
            recipientMeta: "client@example.com",
            items: [{ id: "it-1", name: "White-label Annual Renewal", spec: "12 months", qty: 1, unitPrice: 3600 }],
            summaryText: "",
            notes: "Please include invoice number in remittance.",
            signatureLeftLabel: "Issuer",
            signatureRightLabel: "Client",
          },
        },
      ],
    };

    store.mutate("seed_pdf_template_doc", (snap) => {
      snap.docs.unshift({
        id: "doc_bit2go_tpl",
        title: "Bit2Go 发票模板合集",
        kind: "pdf_template",
        ownerId: "me",
        ownerName: snap.me.name,
        grants: [],
        projectId: null,
        groupId: null,
        visibility: "private",
        content: JSON.stringify(multiPageTemplate),
        createdBy: "person",
        createdAt: now,
        updatedAt: now,
      });
    });

    const result = await invokeRenderPdfTemplateAsync(store, {
      tool: "render_pdf_template",
      botId,
      threadId: targetThreadId,
      args: {
        docTitle: "Bit2Go 发票模板",
        pageName: "白标续费",
        overrides: {
          docNo: "INV-2026-888",
          toName: "Starlight Holdings",
          toEmail: "ap@starlight.example",
          toAddress: "Singapore",
          items: [{ name: "White-label Annual Renewal 2026", spec: "Enterprise", qty: 1, unitPrice: 4200 }],
        },
        filename: "Bit2Go-WhiteLabel-Renewal-2026.pdf",
        sendToThread: true,
        messageText: "已为您生成白标续费发票 PDF。",
      },
    });

    expect(result.ok, JSON.stringify(result)).toBe(true);
    expect(result.code).toBe("OK");
    const data = result.data as {
      ok: boolean;
      attachmentId: string;
      url: string;
      localPath: string;
      filename: string;
      sizeBytes: number;
      pageName: string;
      postedMessageId: string;
      fallback?: "html";
    };

    expect(data.ok).toBe(true);
    expect(data.pageName).toBe("白标续费");
    expect(data.attachmentId).toMatch(/^att_/);
    expect(data.url).toContain(`/api/attachments/${data.attachmentId}/`);
    expect(data.sizeBytes).toBeGreaterThan(0);
    expect(fs.existsSync(data.localPath)).toBe(true);

    if (data.fallback === "html") {
      const htmlContent = fs.readFileSync(data.localPath, "utf8");
      expect(htmlContent).toContain("INV-2026-888");
      expect(htmlContent).toContain("Starlight Holdings");
    } else {
      const header = fs.readFileSync(data.localPath).subarray(0, 5).toString("ascii");
      expect(header).toBe("%PDF-");
      expect(data.filename).toBe("Bit2Go-WhiteLabel-Renewal-2026.pdf");
    }

    expect(data.postedMessageId).toBeTruthy();
    const msgs = store.getSnapshot().messagesByThread[targetThreadId] ?? [];
    const posted = msgs.find((m) => m.id === data.postedMessageId);
    expect(posted).toBeDefined();
    expect(posted?.text).toBe("已为您生成白标续费发票 PDF。");
    expect(posted?.attachments?.length).toBe(1);
    expect(posted?.attachments?.[0]?.id).toBe(data.attachmentId);
    expect(posted?.attachments?.[0]?.url).toBe(data.url);
    expect(posted?.attachments?.[0]?.kind).toBe("file");
  }, 20_000);
});

describe("Track 1 wave 2: docCategories, import_local_files_to_docs, inbox reply, structured excludeRules & script routine mute", () => {
  it("4a. docCategories CRUD + PATCH /api/docs/:id category update & persistence", async () => {
    const { store, dataDir } = createTempStore();
    const crud = handleAssetAndStudioMutations(store);

    // Initially empty
    const initGet = await handleExtendedGetRoute(store, undefined, "/api/doc-categories");
    expect(initGet.handled).toBe(true);
    expect(initGet.status).toBe(200);
    expect((initGet.payload as { categories: string[] }).categories).toEqual([]);

    // POST /api/doc-categories adds trimmed unique categories
    const add1 = await handleExtendedMutationRoute(
      store,
      undefined,
      "POST",
      "/api/doc-categories",
      { name: "  产品宣传图  " },
      simpleMatchPath,
    );
    expect(add1.status).toBe(200);
    expect((add1.payload as { categories: string[] }).categories).toEqual(["产品宣传图"]);

    const addDup = await handleExtendedMutationRoute(
      store,
      undefined,
      "POST",
      "/api/doc-categories",
      { name: "产品宣传图" },
      simpleMatchPath,
    );
    expect((addDup.payload as { categories: string[] }).categories).toEqual(["产品宣传图"]);

    // Create doc and PATCH category to a brand-new category -> auto-added to docCategories
    const created = crud.createDoc({ title: "品牌手册", kind: "doc", content: "v1" });
    expect(created.ok).toBe(true);
    const patched = crud.patchDoc(created.doc.id, { category: "品牌资料" });
    expect(patched.ok).toBe(true);
    expect("doc" in patched && patched.doc?.category).toBe("品牌资料");
    expect(store.getSnapshot().docCategories).toEqual(["产品宣传图", "品牌资料"]);

    // Persistence across store restart
    store.close();
    const reopened = new ThreePaceStore(dataDir);
    stores.push(reopened);
    expect(reopened.getSnapshot().docCategories).toEqual(["产品宣传图", "品牌资料"]);
    expect(reopened.getSnapshot().docs.find((d) => d.id === created.doc.id)?.category).toBe("品牌资料");

    // DELETE /api/doc-categories/:name removes category and clears doc.category on docs using it
    const delRes = await handleExtendedMutationRoute(
      reopened,
      undefined,
      "DELETE",
      `/api/doc-categories/${encodeURIComponent("品牌资料")}`,
      {},
      simpleMatchPath,
    );
    expect(delRes.status).toBe(200);
    expect((delRes.payload as { categories: string[] }).categories).toEqual(["产品宣传图"]);
    expect(reopened.getSnapshot().docs.find((d) => d.id === created.doc.id)?.category).toBeUndefined();
  });

  it("4b. import_local_files_to_docs imports a local .pdf into snap.docs with category and deduplicates on re-run", () => {
    expect(TOOL_DESCRIPTORS.some((t) => t.name === "import_local_files_to_docs")).toBe(true);
    const { store } = createTempStore();

    const srcDir = fs.mkdtempSync(path.join(os.tmpdir(), "3pace-import-src-"));
    tempDirs.push(srcDir);
    const pdfPath = path.join(srcDir, "Bit2Go-Deck-2026.pdf");
    const mdPath = path.join(srcDir, "notes.md");
    fs.writeFileSync(pdfPath, Buffer.from("%PDF-1.4\n% mock pdf bytes\n%%EOF\n", "utf8"));
    fs.writeFileSync(mdPath, "# Product Notes\nHello 3pace", "utf8");

    const first = invokeRegisteredTool(store, {
      tool: "import_local_files_to_docs",
      botId: "bot_assistant",
      args: {
        paths: [srcDir],
        projectId: "proj_bit2go",
        category: "产品宣传图",
        visibility: "private",
      },
    });
    expect(first.ok).toBe(true);
    const data1 = first.data as {
      ok: boolean;
      importedCount: number;
      skippedCount: number;
      docs: Array<{ id: string; title: string; kind: string; category?: string }>;
    };
    expect(data1.ok).toBe(true);
    expect(data1.importedCount).toBe(2);
    expect(data1.skippedCount).toBe(0);
    expect(data1.docs.some((d) => d.kind === "pdf" && d.title === "Bit2Go-Deck-2026" && d.category === "产品宣传图")).toBe(true);
    expect(data1.docs.some((d) => d.kind === "doc" && d.title === "notes" && d.category === "产品宣传图")).toBe(true);

    const snap = store.getSnapshot();
    const importedPdf = snap.docs.find((d) => d.pdfFileName === "Bit2Go-Deck-2026.pdf");
    expect(importedPdf).toBeDefined();
    expect(importedPdf?.kind).toBe("pdf");
    expect(importedPdf?.category).toBe("产品宣传图");
    expect(importedPdf?.projectId).toBe("proj_bit2go");
    expect(importedPdf?.pdfUrl).toContain("/api/attachments/");
    expect(importedPdf?.pdfAttachmentId).toMatch(/^att_/);
    expect(importedPdf?.pdfSizeBytes).toBeGreaterThan(0);
    expect(snap.docCategories).toContain("产品宣传图");

    // Re-running must deduplicate by pdfFileName+projectId (and doc title+projectId)
    const second = invokeRegisteredTool(store, {
      tool: "import_local_files_to_docs",
      botId: "bot_assistant",
      args: {
        paths: [srcDir],
        projectId: "proj_bit2go",
        category: "产品宣传图",
      },
    });
    expect(second.ok).toBe(true);
    const data2 = second.data as { importedCount: number; skippedCount: number; docs: unknown[] };
    expect(data2.importedCount).toBe(0);
    expect(data2.skippedCount).toBe(2);
    expect(data2.docs).toEqual([]);
  });

  it("4c. Structured excludeRules blocks exact sender+subject (noreply@bit2go.io) WITHOUT false-blocking unrelated Bit2Go customer email", async () => {
    const { store, dataDir } = createTempStore();
    const config = {
      ...DEFAULT_ASSISTANT_HEARTBEAT_CONFIG,
      enabled: true,
      excludeRules: [
        "Bit2Go <noreply@bit2go.io> · 异常交易提醒",
        "市场周报",
      ],
    };

    // Exact muted sender + subject -> BLOCKED
    const blockedExact = evaluateExternalEmailSignal(
      "Bit2Go <noreply@bit2go.io> 异常交易提醒 检测到您的账户发生异常交易",
      config,
    );
    expect(blockedExact.keep).toBe(false);

    // Exact muted sender email with different subject -> BLOCKED
    const blockedSender = evaluateExternalEmailSignal(
      "Bit2Go <noreply@bit2go.io> 系统自动通知 本周账户汇总",
      config,
    );
    expect(blockedSender.keep).toBe(false);

    // Unrelated Bit2Go customer email -> MUST NOT be false-blocked!
    const allowedCustomer = evaluateExternalEmailSignal(
      "Alice Chen <alice@enterprise-client.com> Bit2Go 白标合作报价咨询 想了解 Bit2Go 企业方案",
      config,
    );
    expect(allowedCustomer.keep).toBe(true);

    // Plain keyword rule matches full phrase, not 2-char fragment
    expect(evaluateExternalEmailSignal("分析团队 本周市场周报摘要", config).keep).toBe(false);
    expect(evaluateExternalEmailSignal("客户 <vip@client.com> 讨论市场合作预算", config).keep).toBe(true);

    // End-to-end heartbeat run: blocked email never enters inbox or Celine briefing; customer email does
    saveAssistantHeartbeatConfig(dataDir, {
      enabled: true,
      excludeRules: config.excludeRules,
    });
    fs.writeFileSync(
      path.join(dataDir, "gmail-cache.json"),
      JSON.stringify([
        {
          id: "m_muted_1",
          fromName: "Bit2Go <noreply@bit2go.io>",
          subject: "异常交易提醒",
          body: "账户异常提醒测试",
          unread: true,
        },
        {
          id: "m_customer_1",
          fromName: "Alice Chen <alice@enterprise-client.com>",
          subject: "Bit2Go 白标合作咨询",
          body: "您好，我们想咨询 Bit2Go 白标合作报价",
          unread: true,
        },
      ]),
      "utf8",
    );

    const runRes = await runAssistantHeartbeatOnce(store, dataDir, { force: true });
    expect(runRes.ok).toBe(true);
    const inbox = store.getSnapshot().inbox ?? [];
    expect(inbox.some((i) => i.id === "hb_mail_gmail_m_muted_1")).toBe(false);
    expect(inbox.some((i) => i.id === "hb_mail_gmail_m_customer_1")).toBe(true);
  });

  it("4d. Feedback 'less' on script_routine_alert mutes that scriptRoutine and silences future failure alerts", async () => {
    const { store } = createTempStore();
    const created = createScriptRoutine(store, {
      name: "每30分钟健康检查",
      schedule: "*/30 * * * *",
      command: "exit 1",
      notifyMode: "inbox_only",
    });
    expect(created.ok).toBe(true);
    const routineId = created.routine!.id;

    // First failure run creates a script_routine_alert inbox item
    const run1 = await runScriptRoutine(store, routineId);
    expect(run1.ok).toBe(true);
    expect(run1.exitCode).toBe(1);
    expect(run1.inboxItem).toBeTruthy();
    expect(run1.inboxItem?.kind).toBe("script_routine_alert");
    const alertId = run1.inboxItem!.id;

    // Clicking 「不再推送」 (feedback: "less") mutes the scriptRoutine
    const fbRes = await handleExtendedMutationRoute(
      store,
      undefined,
      "POST",
      `/api/inbox/${alertId}/feedback`,
      { feedback: "less" },
      simpleMatchPath,
    );
    expect(fbRes.status).toBe(200);
    expect((fbRes.payload as { mutedRoutineId?: string }).mutedRoutineId).toBe(routineId);

    const updatedRoutine = listScriptRoutines(store).find((r) => r.id === routineId);
    expect(updatedRoutine?.muted).toBe(true);

    // Subsequent failure run on the muted routine creates NO new script_routine_alert inbox item
    const inboxCountBefore = (store.getSnapshot().inbox ?? []).length;
    const run2 = await runScriptRoutine(store, routineId);
    expect(run2.ok).toBe(true);
    expect(run2.exitCode).toBe(1);
    expect(run2.inboxItem).toBeNull();
    expect((store.getSnapshot().inbox ?? []).length).toBe(inboxCountBefore);
  });

  it("4e. POST /api/inbox/:id/reply posts email context + instruction to assistant DM thread", async () => {
    const { store } = createTempStore();
    const now = Date.now();
    store.mutate("seed_email_for_reply", (snap) => {
      if (!snap.bots.some((b) => b.id === "bot_celine")) {
        snap.bots.push({
          id: "bot_celine",
          name: "Celine",
          title: "Personal Assistant",
          ownerId: snap.me.id,
          ownerName: snap.me.name,
          ownerDeviceName: snap.me.deviceName,
          engine: "claude",
          model: "claude-sonnet-4-6",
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
          dmThreadId: "thr_bot_bot_celine",
          createdAt: now,
        });
      }
      snap.me.assistantBotId = "bot_celine";
      snap.inbox = [
        {
          id: "hb_mail_reply_test",
          kind: "resource_shared",
          bucket: "mailbox",
          sourceChannel: "gmail",
          title: "Bit2Go 白标方案报价咨询",
          body: "您好，请问贵司白标方案的年费是多少？",
          summary: "询问白标方案年费",
          fromNodeId: "ext_gmail",
          fromName: "Alice <alice@client.io>",
          status: "info",
          read: false,
          createdAt: now,
          metadata: {
            emailThreadId: "gmail_thr_9988",
            senderEmail: "alice@client.io",
          },
        },
      ];
    });

    const res = await handleExtendedMutationRoute(
      store,
      undefined,
      "POST",
      "/api/inbox/hb_mail_reply_test/reply",
      { instruction: "回复说设置费 5000 USD，年费 3600 USD，邀请下周二视频详聊。" },
      simpleMatchPath,
    );
    expect(res.handled).toBe(true);
    expect(res.status).toBe(200);
    const payload = res.payload as { ok: boolean; threadId: string; botId: string };
    expect(payload.ok).toBe(true);
    expect(payload.threadId).toBeTruthy();
    expect(payload.botId).toBeTruthy();

    const msgs = store.getSnapshot().messagesByThread[payload.threadId] ?? [];
    const lastUserMsg = [...msgs].reverse().find((m) => m.role === "user");
    expect(lastUserMsg?.text).toContain("Bit2Go 白标方案报价咨询");
    expect(lastUserMsg?.text).toContain("gmail_thr_9988");
    expect(lastUserMsg?.text).toContain("5000 USD");
    expect(lastUserMsg?.text).toContain("request_email_send_card");
  });
});
