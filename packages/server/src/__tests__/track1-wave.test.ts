import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { DocItem, Friend, InboxItem } from "@3pace/shared";
import { afterEach, describe, expect, it } from "vitest";
import { ThreePaceStore } from "../db.ts";
import { upsertIncomingDocIntoSnapshot } from "../p2p/sync.ts";
import { handleExtendedMutationRoute } from "../routes-ext.ts";
import { TOOL_DESCRIPTORS, invokeRenderPdfTemplateAsync } from "../tool-registry.ts";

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
  });
});
