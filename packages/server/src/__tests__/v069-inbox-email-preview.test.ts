import { execFile } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import type { InboxItem } from "@3pace/shared";
import { afterEach, describe, expect, it } from "vitest";
import { startThreePaceServer, type RunningThreePaceServer } from "../index.ts";
import {
  classifyInboxCategory,
  normalizeInboxItemBucket,
  type NormalizedInboxItem,
} from "../runtime/assistant-heartbeat.ts";
import { writeComposioConfig } from "../runtime/composio.ts";
import { sanitizePreviewHtml } from "../runtime/office-preview.ts";
import { writeZip } from "../runtime/xlsx-codec.ts";

const execFileAsync = promisify(execFile);

const servers: RunningThreePaceServer[] = [];
const mockHttpServers: http.Server[] = [];
const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

async function startIsolatedServer(prefix: string): Promise<RunningThreePaceServer> {
  process.env.THREE_PACE_TEST_MODE = "1";
  process.env.THREE_PACE_DEMO_SEED = "0";
  const dataDir = makeTempDir(prefix);
  const srv = await startThreePaceServer({ host: "127.0.0.1", port: 0, dataDir });
  servers.push(srv);
  return srv;
}

afterEach(async () => {
  delete process.env.THREE_PACE_COMPOSIO_API;
  delete process.env.THREE_PACE_COMPOSIO_TOOLKITS_API;

  while (servers.length > 0) {
    const srv = servers.pop()!;
    await srv.close();
  }
  while (mockHttpServers.length > 0) {
    const s = mockHttpServers.pop()!;
    await new Promise<void>((resolve) => s.close(() => resolve()));
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  }
});

describe("v0.6.9 Track 2: Unified Inbox 5-Category, Real Direct Email Reply & Office Preview HTML", () => {
  it("1. Classifies inbox items into all 5 categories, populates body, and extracts email reply metadata", async () => {
    const srv = await startIsolatedServer("3pace-v069-inbox-cat-");
    const now = Date.now();

    const seedItems: InboxItem[] = [
      {
        id: "inb_prog_1",
        kind: "script_routine_alert",
        title: "每日构建巡检",
        body: "",
        summary: "",
        fromNodeId: "routine:daily_build",
        fromName: "BuildBot",
        status: "info",
        read: false,
        createdAt: now - 5000,
        metadata: {
          routineId: "rt_1",
          output: "所有 42 项集成测试通过，耗时 18.2s",
        },
      },
      {
        id: "inb_inv_1",
        kind: "friend_request",
        title: "Bob 请求添加你为好友",
        body: "你好，一起协作 3pace！",
        fromNodeId: "peer_bob",
        fromName: "Bob",
        status: "pending",
        read: false,
        createdAt: now - 4000,
      },
      {
        id: "hb_rem_card_card_123",
        kind: "resource_shared",
        title: "待审批 · 执行生产部署脚本",
        body: "请求运行 deploy.sh",
        fromNodeId: "local_assistant",
        fromName: "Celine",
        status: "pending",
        read: false,
        createdAt: now - 3000,
        metadata: {
          actionCardId: "card_123",
        },
      },
      {
        id: "hb_mail_gmail_msg99",
        kind: "resource_shared",
        title: "Q3 合作报价确认",
        body: "Hi Jasper，附件是更新后的 Q3 报价单，请确认。",
        fromNodeId: "ext_gmail",
        fromName: "Alice Chen <alice@acme.io>",
        status: "info",
        read: false,
        bucket: "mailbox",
        sourceChannel: "gmail",
        createdAt: now - 2000,
        metadata: {
          emailThreadId: "thr_gmail_99",
          emailMessageId: "msg_gmail_99",
          draftReply: "Hi Alice，报价单已收到，我们内部确认后今天下午回复你。",
        },
      },
      {
        id: "inb_proactive_1",
        kind: "resource_shared",
        title: "早间简报",
        body: "",
        summary: "今日有 2 个会议、1 封高优邮件待处理。",
        fromNodeId: "local_assistant",
        fromName: "个人助理",
        status: "info",
        read: false,
        createdAt: now - 1000,
      },
    ];

    srv.store.mutate("seed_v069_inbox", (snap) => {
      snap.inbox = seedItems;
    });

    const res = await fetch(`${srv.baseUrl}/api/inbox`);
    expect(res.status).toBe(200);
    const data = (await res.json()) as { ok: boolean; items: NormalizedInboxItem[] };
    expect(data.ok).toBe(true);
    expect(data.items.length).toBe(5);

    const byId = new Map(data.items.map((item) => [item.id, item]));

    // program_push + body populated from metadata.output
    const prog = byId.get("inb_prog_1")!;
    expect(prog.category).toBe("program_push");
    expect(prog.body).toBe("所有 42 项集成测试通过，耗时 18.2s");

    // invite
    expect(byId.get("inb_inv_1")!.category).toBe("invite");

    // approval
    expect(byId.get("hb_rem_card_card_123")!.category).toBe("approval");

    // email + rich reply metadata
    const mail = byId.get("hb_mail_gmail_msg99")!;
    expect(mail.category).toBe("email");
    expect(mail.emailTo).toBe("alice@acme.io");
    expect(mail.emailSubject).toBe("Q3 合作报价确认");
    expect(mail.emailThreadId).toBe("thr_gmail_99");
    expect(mail.emailMessageId).toBe("msg_gmail_99");
    expect(mail.draftReply).toBe("Hi Alice，报价单已收到，我们内部确认后今天下午回复你。");

    // proactive_push + body populated from summary
    const proactive = byId.get("inb_proactive_1")!;
    expect(proactive.category).toBe("proactive_push");
    expect(proactive.body).toBe("今日有 2 个会议、1 封高优邮件待处理。");

    // Category query filter
    const emailOnlyRes = await fetch(`${srv.baseUrl}/api/inbox?category=email`);
    const emailOnly = (await emailOnlyRes.json()) as { ok: boolean; items: NormalizedInboxItem[] };
    expect(emailOnly.items.map((i) => i.id)).toEqual(["hb_mail_gmail_msg99"]);

    // Direct helper sanity check
    expect(
      classifyInboxCategory(
        normalizeInboxItemBucket({
          id: "x1",
          kind: "group_invite",
          title: "邀请加入设计组",
          body: "",
          fromNodeId: "p1",
          fromName: "Carol",
          status: "pending",
          read: false,
          createdAt: now,
        }),
      ),
    ).toBe("invite");
  });

  it("2. POST /api/inbox/:itemId/reply-email validates input and returns clear Chinese error when no mailbox is connected", async () => {
    const srv = await startIsolatedServer("3pace-v069-reply-nomail-");

    srv.store.mutate("seed_email_item", (snap) => {
      snap.inbox = [
        {
          id: "hb_mail_gmail_101",
          kind: "resource_shared",
          title: "合同条款确认",
          body: "请查看第三条付款周期。",
          fromNodeId: "ext_gmail",
          fromName: "Vendor <vendor@example.com>",
          status: "info",
          read: false,
          bucket: "mailbox",
          sourceChannel: "gmail",
          createdAt: Date.now(),
          metadata: { emailThreadId: "thr_101" },
        },
      ];
    });

    // Missing item -> 404
    const notFound = await fetch(`${srv.baseUrl}/api/inbox/nonexistent/reply-email`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ body: "好的" }),
    });
    expect(notFound.status).toBe(404);

    // Empty body -> 400
    const emptyBody = await fetch(`${srv.baseUrl}/api/inbox/hb_mail_gmail_101/reply-email`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ body: "   " }),
    });
    expect(emptyBody.status).toBe(400);
    const emptyJson = (await emptyBody.json()) as { ok: boolean; error: string };
    expect(emptyJson.ok).toBe(false);

    // No mailbox connected -> 400 with clear Chinese message
    const noMailbox = await fetch(`${srv.baseUrl}/api/inbox/hb_mail_gmail_101/reply-email`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ body: "条款没问题，请安排盖章。" }),
    });
    expect(noMailbox.status).toBe(400);
    const noMailboxJson = (await noMailbox.json()) as { ok: boolean; error: string };
    expect(noMailboxJson.ok).toBe(false);
    expect(noMailboxJson.error).toContain("未连接邮箱账号");
  });

  it("3. POST /api/inbox/:itemId/reply-email sends real email via connected Composio Gmail and marks item read/replied", async () => {
    const capturedExecCalls: Array<{ tool: string; body: Record<string, unknown> }> = [];
    const mockComposio = http.createServer((req, res) => {
      const url = new URL(req.url || "/", "http://127.0.0.1");
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        const raw = Buffer.concat(chunks).toString("utf8");
        let parsed: Record<string, unknown> = {};
        try {
          parsed = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
        } catch {
          // ignore
        }

        if (req.method === "GET" && url.pathname.includes("/connected_accounts")) {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              items: [
                {
                  id: "ca_gmail_primary",
                  status: "ACTIVE",
                  toolkit: { slug: "gmail" },
                  user_id: "3pace_test_user",
                },
              ],
            }),
          );
          return;
        }

        if (req.method === "POST" && url.pathname.endsWith("/tools/execute/GMAIL_SEND_EMAIL")) {
          capturedExecCalls.push({ tool: "GMAIL_SEND_EMAIL", body: parsed });
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              successful: true,
              data: { id: "gmail_sent_msg_777" },
            }),
          );
          return;
        }

        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true, items: [] }));
      });
    });
    mockHttpServers.push(mockComposio);

    await new Promise<void>((resolve) => mockComposio.listen(0, "127.0.0.1", () => resolve()));
    const addr = mockComposio.address();
    const mockPort = typeof addr === "object" && addr ? addr.port : 0;
    process.env.THREE_PACE_COMPOSIO_API = `http://127.0.0.1:${mockPort}/api/v3.1`;
    process.env.THREE_PACE_COMPOSIO_TOOLKITS_API = `http://127.0.0.1:${mockPort}/api/v3`;

    const srv = await startIsolatedServer("3pace-v069-reply-gmail-");
    writeComposioConfig(srv.store.dataDir, {
      apiKey: "ak_test_composio_key_1234",
      userId: "3pace_test_user",
      accountSlots: [
        {
          id: "slot_gmail_1",
          appSlug: "gmail",
          label: "工作邮箱",
          userId: "3pace_test_user",
          status: "connected",
          connectedAccountId: "ca_gmail_primary",
          connectedAt: Date.now(),
        },
      ],
    });

    srv.store.mutate("seed_email_item_2", (snap) => {
      snap.inbox = [
        {
          id: "hb_mail_gmail_202",
          kind: "resource_shared",
          title: "下周产品评审时间",
          body: "周三下午两点可以吗？",
          fromNodeId: "ext_gmail",
          fromName: "PM <pm@partner.com>",
          status: "pending",
          read: false,
          bucket: "mailbox",
          sourceChannel: "gmail",
          createdAt: Date.now(),
          metadata: { emailThreadId: "thr_202" },
        },
      ];
    });

    const replyRes = await fetch(`${srv.baseUrl}/api/inbox/hb_mail_gmail_202/reply-email`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        body: "周三下午两点可以，我已预留日程。",
      }),
    });

    expect(replyRes.status).toBe(200);
    const replyJson = (await replyRes.json()) as {
      ok: boolean;
      sentVia: string;
      messageId: string | null;
      item: NormalizedInboxItem;
    };
    expect(replyJson.ok).toBe(true);
    expect(replyJson.sentVia).toBe("composio:gmail");
    expect(replyJson.messageId).toBe("gmail_sent_msg_777");
    expect(replyJson.item.read).toBe(true);
    expect(replyJson.item.replyText).toBe("周三下午两点可以，我已预留日程。");
    expect(typeof replyJson.item.repliedAt).toBe("number");

    expect(capturedExecCalls.length).toBe(1);
    const sentArgs = capturedExecCalls[0]!.body.arguments as Record<string, unknown>;
    expect(sentArgs.recipient_email).toBe("pm@partner.com");
    expect(sentArgs.subject).toBe("Re: 下周产品评审时间");
    expect(sentArgs.body).toBe("周三下午两点可以，我已预留日程。");
    expect(sentArgs.thread_id).toBe("thr_202");
  });

  it("4. GET /api/files/preview-html enforces path safety and converts .rtf, .docx, .pptx, and .csv to sanitized HTML", async () => {
    const srv = await startIsolatedServer("3pace-v069-preview-");
    const attDir = path.join(srv.store.dataDir, "attachments");
    fs.mkdirSync(attDir, { recursive: true });

    // Path traversal blocked -> 403
    const traversalRes = await fetch(
      `${srv.baseUrl}/api/files/preview-html?path=${encodeURIComponent("../../../../etc/hosts")}`,
    );
    expect(traversalRes.status).toBe(403);

    const outsideRes = await fetch(
      `${srv.baseUrl}/api/files/preview-html?path=${encodeURIComponent("/etc/hosts")}`,
    );
    expect(outsideRes.status).toBe(403);

    // Unsupported extension -> 415
    const binPath = path.join(attDir, "att_bin1-archive.bin");
    fs.writeFileSync(binPath, Buffer.from([0x00, 0x01, 0x02]));
    const binRes = await fetch(`${srv.baseUrl}/api/files/preview-html?attachmentId=att_bin1`);
    expect(binRes.status).toBe(415);

    // PPTX conversion via zip reader
    const pptxBuf = writeZip([
      {
        name: "ppt/slides/slide1.xml",
        data: Buffer.from(
          '<?xml version="1.0" encoding="UTF-8"?><p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>3pace 季度路线图</a:t></a:r></a:p><a:p><a:r><a:t>统一收件箱 &amp; 文档预览</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>',
          "utf8",
        ),
      },
      {
        name: "ppt/slides/slide2.xml",
        data: Buffer.from(
          '<?xml version="1.0" encoding="UTF-8"?><p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>第二页总结</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>',
          "utf8",
        ),
      },
    ]);
    const pptxPath = path.join(attDir, "att_ppt1-roadmap.pptx");
    fs.writeFileSync(pptxPath, pptxBuf);
    const pptxRes = await fetch(`${srv.baseUrl}/api/files/preview-html?attachmentId=att_ppt1`);
    expect(pptxRes.status).toBe(200);
    const pptxJson = (await pptxRes.json()) as { ok: boolean; html: string; title: string; ext: string };
    expect(pptxJson.ok).toBe(true);
    expect(pptxJson.ext).toBe(".pptx");
    expect(pptxJson.html).toContain("第 1 页");
    expect(pptxJson.html).toContain("3pace 季度路线图");
    expect(pptxJson.html).toContain("统一收件箱 &amp; 文档预览");
    expect(pptxJson.html).toContain("第 2 页");
    expect(pptxJson.html).toContain("第二页总结");

    // CSV table preview via docId lookup
    const csvPath = path.join(attDir, "att_csv1-metrics.csv");
    fs.writeFileSync(csvPath, "Metric,Value\nDAU,1200\nRetention,68%\n", "utf8");
    srv.store.mutate("seed_csv_doc", (snap) => {
      snap.docs.push({
        id: "doc_csv_1",
        title: "metrics.csv",
        kind: "file",
        ownerId: snap.me.id,
        ownerName: snap.me.name,
        visibility: "private",
        grants: [],
        content: "",
        fileAttachmentId: "att_csv1",
        fileName: "metrics.csv",
        createdBy: "person",
        createdAt: Date.now(),
        updatedAt: Date.now(),
      });
    });
    const csvRes = await fetch(`${srv.baseUrl}/api/files/preview-html?docId=doc_csv_1`);
    expect(csvRes.status).toBe(200);
    const csvJson = (await csvRes.json()) as { ok: boolean; html: string; title: string; ext: string };
    expect(csvJson.ok).toBe(true);
    expect(csvJson.ext).toBe(".csv");
    expect(csvJson.html).toContain("<table>");
    expect(csvJson.html).toContain("1200");

    // macOS textutil conversion for .rtf and .docx
    if (process.platform === "darwin") {
      const rtfPath = path.join(attDir, "att_rtf1-sample.rtf");
      fs.writeFileSync(
        rtfPath,
        "{\\rtf1\\ansi\\deff0 {\\fonttbl {\\f0 Helvetica;}}\\f0\\fs24 Hello 3pace RTF Preview!}",
        "utf8",
      );
      const rtfRes = await fetch(`${srv.baseUrl}/api/files/preview-html?attachmentId=att_rtf1`);
      expect(rtfRes.status).toBe(200);
      const rtfJson = (await rtfRes.json()) as { ok: boolean; html: string; title: string; ext: string };
      expect(rtfJson.ok).toBe(true);
      expect(rtfJson.ext).toBe(".rtf");
      expect(rtfJson.html).toContain("Hello 3pace RTF Preview!");
      expect(rtfJson.html.toLowerCase()).not.toContain("<script");

      // Generate a real .docx using macOS textutil and preview it
      const docxPath = path.join(attDir, "att_docx1-report.docx");
      await execFileAsync("textutil", ["-convert", "docx", "-output", docxPath, rtfPath]);
      const docxRes = await fetch(`${srv.baseUrl}/api/files/preview-html?attachmentId=att_docx1`);
      expect(docxRes.status).toBe(200);
      const docxJson = (await docxRes.json()) as { ok: boolean; html: string; title: string; ext: string };
      expect(docxJson.ok).toBe(true);
      expect(docxJson.ext).toBe(".docx");
      expect(docxJson.html).toContain("Hello 3pace RTF Preview!");
    }

    // Sanitizer strips <script> and inline handlers
    const sanitized = sanitizePreviewHtml(
      '<p onclick="alert(1)">Safe</p><script>alert("xss")</script><a href="javascript:evil()">link</a>',
    );
    expect(sanitized).toContain("Safe");
    expect(sanitized.toLowerCase()).not.toContain("<script");
    expect(sanitized.toLowerCase()).not.toContain("onclick=");
    expect(sanitized.toLowerCase()).not.toContain("javascript:");
  });
});
