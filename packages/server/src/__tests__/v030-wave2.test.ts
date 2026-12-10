import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import type { Bot, DocItem, Group } from "@3pace/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { clearLocalModelsCache } from "../ai/engines.ts";
import { runLocalOpenAiStream, runOllamaStream, runSinglePrompt } from "../ai/runner.ts";
import { type RunningThreePaceServer, startThreePaceServer } from "../index.ts";
import { CHROME_PDF_TIMEOUT_MS, renderDocToPrintHtml, resolveChromeBinaryPath } from "../runtime/pdf-export.ts";
import { decodeXlsx, encodeXlsx, writeZip } from "../runtime/xlsx-codec.ts";

/** one export request: Chrome is bounded server-side (complete PDF ends the run; 25s deadline) */
const EXPORT_REQUEST_TIMEOUT_MS = 30_000;

async function api<T>(
  baseUrl: string,
  route: string,
  init?: RequestInit,
): Promise<{ status: number; body: T; headers: Headers }> {
  const res = await fetch(`${baseUrl}${route}`, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      ...(init?.headers ?? {}),
    },
  });
  const body = (await res.json()) as T;
  return { status: res.status, body, headers: res.headers };
}

function startMockHttpServer(
  handler: (req: http.IncomingMessage, res: http.ServerResponse) => void,
): Promise<{ server: http.Server; baseUrl: string; close: () => Promise<void> }> {
  return new Promise((resolve, reject) => {
    const server = http.createServer(handler);
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      if (!addr || typeof addr === "string") {
        reject(new Error("Failed to bind mock server"));
        return;
      }
      resolve({
        server,
        baseUrl: `http://127.0.0.1:${addr.port}`,
        close: () => new Promise<void>((resClose) => server.close(() => resClose())),
      });
    });
  });
}

describe("3pace v0.3.0 Wave 2A backend pillars", () => {
  let tmpDir: string;
  let srv: RunningThreePaceServer;
  const prevTestMode = process.env.THREE_PACE_TEST_MODE;
  const prevDisableAutoResume = process.env.THREE_PACE_DISABLE_AUTO_RESUME;

  beforeAll(async () => {
    process.env.THREE_PACE_TEST_MODE = "1";
    process.env.THREE_PACE_DISABLE_AUTO_RESUME = "1";
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "3pace-v030-wave2-"));
    srv = await startThreePaceServer({ port: 0, host: "127.0.0.1", dataDir: tmpDir });

    const botRes = await api<{ ok: boolean; bot: Bot }>(srv.baseUrl, "/api/bots", {
      method: "POST",
      body: JSON.stringify({ name: "Mingo", title: "财务分析师", engine: "claude", model: "claude-opus-4-6" }),
    });
    await api<{ ok: boolean; group: Group }>(srv.baseUrl, "/api/groups", {
      method: "POST",
      body: JSON.stringify({
        name: "Wave2 Ops Room",
        memberBotIds: [botRes.body.bot.id],
      }),
    });
  });

  afterAll(async () => {
    // bounded shutdown: in-flight Chrome renders are killed by close(); never let cleanup hang the hook
    const closed = await Promise.race([
      srv.close().then(() => "closed"),
      new Promise<string>((r) => setTimeout(() => r("close_timeout"), 8_000).unref()),
    ]);
    if (closed !== "closed") console.warn("[v030-wave2] server close exceeded 8s");
    fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    if (prevTestMode === undefined) delete process.env.THREE_PACE_TEST_MODE;
    else process.env.THREE_PACE_TEST_MODE = prevTestMode;
    if (prevDisableAutoResume === undefined) delete process.env.THREE_PACE_DISABLE_AUTO_RESUME;
    else process.env.THREE_PACE_DISABLE_AUTO_RESUME = prevDisableAutoResume;
  });

  it("1. Zero-dependency .xlsx codec roundtrip + sharedStrings + export-xlsx & import-xlsx routes", async () => {
    const columns = ["渠道", "名称 & 描述", "金额 (USD)", "净利公式", "备注"];
    const rows = [
      ["SG-01", '星展企银 <FAST> & "Pro"', "48200", "=C2-385.6", "Singapore's #1"],
      ["ID-02", "印尼中亚银行 VA", "27800.5", "=C3-417", "正常 & <OK>"],
      ["HK-03", "香港转数快", "-125.25", "0", "调整项"],
    ];

    const encoded = encodeXlsx("月度清算台账", columns, rows);
    expect(encoded.subarray(0, 4).equals(Buffer.from([0x50, 0x4b, 0x03, 0x04]))).toBe(true);

    const decoded = decodeXlsx(encoded);
    expect(decoded.sheetName).toBe("月度清算台账");
    expect(decoded.columns).toEqual(columns);
    expect(decoded.rows).toEqual(rows);

    // Also verify decoding a synthetic Excel file using sharedStrings.xml (t="s") + sparse cells
    const sstXlsx = writeZip([
      {
        name: "xl/workbook.xml",
        data: Buffer.from(
          `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="SharedTest" sheetId="1" r:id="rId1"/></sheets></workbook>`,
          "utf8",
        ),
      },
      {
        name: "xl/_rels/workbook.xml.rels",
        data: Buffer.from(
          `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>`,
          "utf8",
        ),
      },
      {
        name: "xl/sharedStrings.xml",
        data: Buffer.from(
          `<sst><si><t>项目</t></si><si><t>A &amp; B &lt;C&gt;</t></si><si><r><t>富</t></r><r><t>文本</t></r></si></sst>`,
          "utf8",
        ),
      },
      {
        name: "xl/worksheets/sheet1.xml",
        data: Buffer.from(
          `<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="C1" t="str"><v>分数</v></c></row><row r="2"><c r="A2" t="s"><v>1</v></c><c r="B2" t="s"><v>2</v></c><c r="C2"><v>99.5</v></c></row></sheetData></worksheet>`,
          "utf8",
        ),
      },
    ]);
    const decodedSst = decodeXlsx(sstXlsx);
    expect(decodedSst.sheetName).toBe("SharedTest");
    expect(decodedSst.columns).toEqual(["项目", "", "分数"]);
    expect(decodedSst.rows).toEqual([["A & B <C>", "富文本", "99.5"]]);

    // Create a 3pace sheet doc and export via POST /api/docs/:id/export-xlsx
    const createdSheet = await api<{ ok: boolean; doc: DocItem }>(srv.baseUrl, "/api/docs", {
      method: "POST",
      body: JSON.stringify({
        title: "Q4 资金流水",
        kind: "sheet",
        sheets: [
          {
            id: "tab_q4",
            title: "Q4 汇总",
            frozenRows: 1,
            frozenCols: 0,
            colWidths: {},
            rows: [
              [{ raw: "科目" }, { raw: "金额" }, { raw: "说明" }],
              [{ raw: "软件订阅" }, { raw: "1299.5" }, { raw: "Claude & Codex <Team>" }],
              [{ raw: "云主机" }, { raw: "450" }, { raw: "新加坡节点" }],
            ],
          },
        ],
      }),
    });
    expect(createdSheet.status).toBe(200);
    const sheetDocId = createdSheet.body.doc.id;

    const expRes = await api<{ ok: boolean; filename: string; url: string }>(
      srv.baseUrl,
      `/api/docs/${sheetDocId}/export-xlsx`,
      { method: "POST", body: JSON.stringify({}) },
    );
    expect(expRes.status).toBe(200);
    expect(expRes.body.ok).toBe(true);
    expect(expRes.body.filename).toMatch(/\.xlsx$/);
    expect(expRes.body.url).toMatch(/^\/api\/attachments\//);

    // Fetch exported file via returned attachment URL and decode it
    const attFetch = await fetch(`${srv.baseUrl}${expRes.body.url}`);
    expect(attFetch.status).toBe(200);
    expect(attFetch.headers.get("content-type")).toBe(
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    );
    const exportedBuf = Buffer.from(await attFetch.arrayBuffer());
    const reDecoded = decodeXlsx(exportedBuf);
    expect(reDecoded.sheetName).toBe("Q4 汇总");
    expect(reDecoded.columns).toEqual(["科目", "金额", "说明"]);
    expect(reDecoded.rows).toEqual([
      ["软件订阅", "1299.5", "Claude & Codex <Team>"],
      ["云主机", "450", "新加坡节点"],
    ]);

    // Direct ?download=1 stream
    const dlRes = await fetch(`${srv.baseUrl}/api/docs/${sheetDocId}/export-xlsx?download=1`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    expect(dlRes.status).toBe(200);
    expect(dlRes.headers.get("content-type")).toBe(
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    );
    const dlBuf = Buffer.from(await dlRes.arrayBuffer());
    expect(decodeXlsx(dlBuf).rows.length).toBe(2);

    // Import .xlsx back via POST /api/docs/import-xlsx
    const impXlsx = await api<{ ok: boolean; doc: DocItem; format: string }>(
      srv.baseUrl,
      "/api/docs/import-xlsx",
      {
        method: "POST",
        body: JSON.stringify({
          title: "导入的 Q4 资金流水",
          filename: "q4.xlsx",
          base64: exportedBuf.toString("base64"),
        }),
      },
    );
    expect(impXlsx.status).toBe(200);
    expect(impXlsx.body.ok).toBe(true);
    expect(impXlsx.body.format).toBe("xlsx");
    expect(impXlsx.body.doc.kind).toBe("sheet");
    expect(impXlsx.body.doc.visibility).toBe("private");
    expect(impXlsx.body.doc.sheets?.[0]?.rows[0]?.map((c) => c.raw)).toEqual(["科目", "金额", "说明"]);
    expect(impXlsx.body.doc.sheets?.[0]?.rows[1]?.map((c) => c.raw)).toEqual([
      "软件订阅",
      "1299.5",
      "Claude & Codex <Team>",
    ]);

    // Import .csv via POST /api/docs/import-xlsx
    const csvSample = '姓名,部门,预算\n"陈明, Jr.",产品研发,12000\n林悦,市场运营,8500\n';
    const impCsv = await api<{ ok: boolean; doc: DocItem; format: string }>(
      srv.baseUrl,
      "/api/docs/import-xlsx",
      {
        method: "POST",
        body: JSON.stringify({
          filename: "budget.csv",
          base64: Buffer.from(csvSample, "utf8").toString("base64"),
        }),
      },
    );
    expect(impCsv.status).toBe(200);
    expect(impCsv.body.format).toBe("csv");
    expect(impCsv.body.doc.visibility).toBe("private");
    expect(impCsv.body.doc.sheets?.[0]?.rows[0]?.map((c) => c.raw)).toEqual(["姓名", "部门", "预算"]);
    expect(impCsv.body.doc.sheets?.[0]?.rows[1]?.map((c) => c.raw)).toEqual(["陈明, Jr.", "产品研发", "12000"]);
  });

  it("2. A4 Vector PDF Export for pdf_template, doc, and 16:9 slide", async () => {
    const invoicePayload = {
      templateType: "invoice",
      header: {
        company: "3pace Technologies Pte. Ltd.",
        title: "商业发票 Commercial Invoice",
        subtitle: "Enterprise Workspace Subscription",
        documentNo: "INV-2026-0301",
        date: "2026-12-05",
      },
      meta: [
        { label: "客户 / Bill To", value: "Acme Fintech SG" },
        { label: "币种 / Currency", value: "USD" },
      ],
      items: [
        { description: "3pace Team Core License", quantity: 10, unitPrice: 29, unit: "seats" },
        { description: "On-Premises Local LLM Bridge", quantity: 1, unitPrice: 500 },
      ],
      totals: { tax: 71.1, currency: "USD" },
      notes: "请在 14 个工作日内完成对公打款。",
      footer: { left: "3pace Billing Dept.", right: "Page 1" },
    };

    const createdTpl = await api<{ ok: boolean; doc: DocItem }>(srv.baseUrl, "/api/docs", {
      method: "POST",
      body: JSON.stringify({
        title: "2026-12 Invoice",
        kind: "pdf_template",
        content: JSON.stringify(invoicePayload),
      }),
    });
    expect(createdTpl.status).toBe(200);
    const tplDoc = createdTpl.body.doc;

    // Verify A4 HTML rendering structure
    const tplHtml = renderDocToPrintHtml(tplDoc);
    expect(tplHtml).toContain("@page");
    expect(tplHtml).toContain("size: A4");
    expect(tplHtml).toContain("margin: 14mm");
    expect(tplHtml).toContain("PingFang SC");
    expect(tplHtml).toContain("INVOICE");
    expect(tplHtml).toContain("3pace Team Core License");
    expect(tplHtml).toContain("USD 861.10");

    // Verify Desktop PdfTemplateData schema compatibility (preset, docTitle, currency, taxRate, summaryText, signatures)
    const desktopTplPayload = {
      version: 1,
      preset: "quotation",
      landscape: false,
      currency: "CNY",
      taxRate: 6,
      docTitle: "企业版年度报价单",
      docSubtitle: "3pace Enterprise Annual Quotation",
      docNo: "QT-2026-8801",
      issueDate: "2026-12-05",
      dueDate: "2026-12-19",
      issuerName: "3pace 星际研发有限公司",
      issuerMeta: "新加坡滨海湾金融中心",
      recipientName: "未来金融科技集团",
      recipientMeta: "采购部 · 张经理",
      items: [
        { id: "li-1", name: "私有化部署授权", spec: "含 50 席位与本地模型桥接", qty: 2, unitPrice: 10000 },
        { id: "li-2", name: "专属技术顾问支持", spec: "7x24 响应", qty: 1, unitPrice: 5000 },
      ],
      summaryText: "本报价单有效期为 14 个自然日，支持对公银行转账。",
      notes: "签约后 3 个工作日内交付部署包。",
      signatureLeftLabel: "供应商签章（3pace）",
      signatureRightLabel: "客户确认签章",
    };
    const desktopTplDoc: DocItem = {
      ...tplDoc,
      id: "doc_desktop_tpl_1",
      title: "Fallback Doc Title",
      kind: "pdf_template",
      content: JSON.stringify(desktopTplPayload),
    };
    const desktopTplHtml = renderDocToPrintHtml(desktopTplDoc);
    expect(desktopTplHtml).toContain("企业版年度报价单");
    expect(desktopTplHtml).toContain("QUOTATION");
    expect(desktopTplHtml).toContain("QT-2026-8801");
    expect(desktopTplHtml).toContain("3pace 星际研发有限公司");
    expect(desktopTplHtml).toContain("未来金融科技集团");
    expect(desktopTplHtml).toContain("私有化部署授权");
    expect(desktopTplHtml).toContain("CNY 25,000.00");
    expect(desktopTplHtml).toContain("CNY 1,500.00");
    expect(desktopTplHtml).toContain("CNY 26,500.00");
    expect(desktopTplHtml).toContain("本报价单有效期为 14 个自然日");
    expect(desktopTplHtml).toContain("供应商签章（3pace）");
    expect(desktopTplHtml).toContain("客户确认签章");

    // Verify slide 16:9 HTML rendering
    const slideDoc: DocItem = {
      ...tplDoc,
      kind: "slide",
      title: "3pace v0.3.0 Release",
      slides: [
        { id: "s1", title: "3pace v0.3.0", subtitle: "Local-First AI Workspace", bullets: ["A4 PDF", "Native XLSX"] },
        { id: "s2", title: "MCP Ecosystem", bullets: ["Cursor", "Claude Desktop", "Antigravity"] },
      ],
    };
    const slideHtml = renderDocToPrintHtml(slideDoc);
    expect(slideHtml).toContain("size: 297mm 167mm");
    expect(slideHtml).toContain("page-break-after: always");
    expect(slideHtml).toContain("MCP Ecosystem");

    // Verify live POST /api/docs/:id/export-pdf
    const exportRes = await api<{
      ok: boolean;
      filename: string;
      url: string | null;
      htmlFallback?: string;
      engine: "chrome_pdf" | "html_only";
      fallbackReason?: string;
    }>(srv.baseUrl, `/api/docs/${tplDoc.id}/export-pdf`, {
      method: "POST",
      body: JSON.stringify({ filename: "invoice-2026-12.pdf" }),
      // each export request is bounded on its own (Chrome itself is bounded server-side)
      signal: AbortSignal.timeout(EXPORT_REQUEST_TIMEOUT_MS),
    });
    expect(exportRes.status).toBe(200);
    expect(exportRes.body.ok).toBe(true);
    expect(exportRes.body.filename).toBe("invoice-2026-12.pdf");

    const hasChrome = resolveChromeBinaryPath() !== null;
    if (hasChrome) {
      // Diagnostics: engine mismatch prints the whole export response (Chrome exit / timeout / output file stage).
      expect(exportRes.body.engine, JSON.stringify(exportRes.body).slice(0, 2000)).toBe("chrome_pdf");
      // Track 7: each pdf_template export is published under its own attachment id (never over an older same-name file).
      expect(exportRes.body.url).toMatch(/^\/api\/attachments\/att_[a-f0-9]+\/invoice-2026-12\.pdf$/);
      const fetchedPdf = await fetch(`${srv.baseUrl}${exportRes.body.url}`);
      expect(fetchedPdf.status).toBe(200);
      expect(fetchedPdf.headers.get("content-type")).toBe("application/pdf");
      const pdfBytes = Buffer.from(await fetchedPdf.arrayBuffer());
      expect(pdfBytes.subarray(0, 5).toString("ascii")).toBe("%PDF-");
      expect(pdfBytes.length).toBeGreaterThan(1000);

      // Direct ?download=1 stream
      const dlPdfRes = await fetch(`${srv.baseUrl}/api/docs/${tplDoc.id}/export-pdf?download=1`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
        signal: AbortSignal.timeout(EXPORT_REQUEST_TIMEOUT_MS),
      });
      expect(dlPdfRes.status).toBe(200);
      expect(dlPdfRes.headers.get("content-type"), `Chrome fallback: ${dlPdfRes.headers.get("x-3pace-pdf-fallback-reason")}`).toBe(
        "application/pdf",
      );
      const dlBytes = Buffer.from(await dlPdfRes.arrayBuffer());
      expect(dlBytes.subarray(0, 5).toString("ascii")).toBe("%PDF-");
    } else {
      expect(exportRes.body.engine).toBe("html_only");
      expect(exportRes.body.htmlFallback).toContain("size: A4");
    }
    // two real Chrome renders under full-suite load, each allowed 30 s (+ one retry on a transient failure)
  }, Math.max(4 * CHROME_PDF_TIMEOUT_MS, 2 * EXPORT_REQUEST_TIMEOUT_MS + 10_000));

  it("3. Local Models detection (GET /api/ai/local-models) + streaming local_openai & ollama runners", async () => {
    const prevOllamaHost = process.env.OLLAMA_HOST;
    const prevLocalOpenAi = process.env.LOCAL_OPENAI_URL;

    const mockOpenAi = await startMockHttpServer((req, res) => {
      if (req.method === "GET" && req.url === "/v1/models") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            object: "list",
            data: [
              { id: "mlx-community/Qwen2.5-14B-Instruct-4bit", object: "model" },
              { id: "lmstudio-llama-3.3-70b", object: "model" },
            ],
          }),
        );
        return;
      }
      if (req.method === "POST" && req.url === "/v1/chat/completions") {
        res.writeHead(200, {
          "Content-Type": "text/event-stream; charset=utf-8",
          "Cache-Control": "no-cache",
        });
        const chunks = [
          { choices: [{ delta: { content: "你好，" } }] },
          { choices: [{ delta: { content: "这是来自本地 MLX " } }] },
          { choices: [{ delta: { content: "模型的流式回复！" } }] },
        ];
        for (const c of chunks) {
          res.write(`data: ${JSON.stringify(c)}\n\n`);
        }
        res.write("data: [DONE]\n\n");
        res.end();
        return;
      }
      res.writeHead(404);
      res.end();
    });

    const mockOllama = await startMockHttpServer((req, res) => {
      if (req.method === "GET" && req.url === "/api/tags") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            models: [
              { name: "qwen2.5:14b", size: 9_000_000_000 },
              { name: "deepseek-r1:8b", size: 4_900_000_000 },
            ],
          }),
        );
        return;
      }
      if (req.method === "POST" && req.url === "/api/chat") {
        res.writeHead(200, { "Content-Type": "application/x-ndjson" });
        res.write(`${JSON.stringify({ message: { role: "assistant", content: "Ollama " }, done: false })}\n`);
        res.write(`${JSON.stringify({ message: { role: "assistant", content: "offline OK!" }, done: true })}\n`);
        res.end();
        return;
      }
      res.writeHead(404);
      res.end();
    });

    try {
      process.env.LOCAL_OPENAI_URL = mockOpenAi.baseUrl;
      process.env.OLLAMA_HOST = mockOllama.baseUrl;
      clearLocalModelsCache();

      const detectRes = await api<{
        ok: boolean;
        ollama: { reachable: boolean; baseUrl: string; models: Array<{ id: string }> };
        localOpenAi: { reachable: boolean; baseUrl: string; models: Array<{ id: string }> };
      }>(srv.baseUrl, "/api/ai/local-models?force=1");

      expect(detectRes.status).toBe(200);
      expect(detectRes.body.ok).toBe(true);
      expect(detectRes.body.ollama.reachable).toBe(true);
      expect(detectRes.body.ollama.models.map((m) => m.id)).toEqual(["qwen2.5:14b", "deepseek-r1:8b"]);
      expect(detectRes.body.localOpenAi.reachable).toBe(true);
      expect(detectRes.body.localOpenAi.models.map((m) => m.id)).toEqual([
        "mlx-community/Qwen2.5-14B-Instruct-4bit",
        "lmstudio-llama-3.3-70b",
      ]);

      // Direct local_openai streaming helper test
      const deltas: string[] = [];
      const streamedText = await runLocalOpenAiStream(
        { baseUrl: mockOpenAi.baseUrl, model: "mlx-community/Qwen2.5-14B-Instruct-4bit" },
        "You are a local offline assistant.",
        "打个招呼",
        new AbortController().signal,
        (chunk) => deltas.push(chunk),
      );
      expect(deltas).toEqual(["你好，", "这是来自本地 MLX ", "模型的流式回复！"]);
      expect(streamedText).toBe("你好，这是来自本地 MLX 模型的流式回复！");

      // Direct ollama streaming helper test
      const ollamaDeltas: string[] = [];
      const ollamaText = await runOllamaStream(
        { baseUrl: mockOllama.baseUrl, model: "qwen2.5:14b" },
        "",
        "ping",
        new AbortController().signal,
        (chunk) => ollamaDeltas.push(chunk),
      );
      expect(ollamaDeltas).toEqual(["Ollama ", "offline OK!"]);
      expect(ollamaText).toBe("Ollama offline OK!");

      // End-to-end Bot configured with engine: "local_openai" through runSinglePrompt
      const localBotRes = await api<{ ok: boolean; bot: Bot }>(srv.baseUrl, "/api/bots", {
        method: "POST",
        body: JSON.stringify({
          name: "LocalMLX",
          title: "离线本地模型",
          engine: "local_openai",
          model: "mlx-community/Qwen2.5-14B-Instruct-4bit",
        }),
      });
      expect(localBotRes.status).toBe(200);

      const runnerDeltas: string[] = [];
      const runnerOut = await runSinglePrompt(srv.store, {
        bot: localBotRes.body.bot,
        systemContext: "Offline mode",
        userPrompt: "Hello local",
        rawPromptMode: true,
        onDelta: (d) => runnerDeltas.push(d),
      });
      expect(runnerOut).toBe("你好，这是来自本地 MLX 模型的流式回复！");
      expect(runnerDeltas.length).toBe(3);
    } finally {
      if (prevOllamaHost === undefined) delete process.env.OLLAMA_HOST;
      else process.env.OLLAMA_HOST = prevOllamaHost;
      if (prevLocalOpenAi === undefined) delete process.env.LOCAL_OPENAI_URL;
      else process.env.LOCAL_OPENAI_URL = prevLocalOpenAi;
      clearLocalModelsCache();
      await mockOpenAi.close();
      await mockOllama.close();
    }
  });

  it("4. External 3pace MCP Server (stdio JSON-RPC 2.0) + GET /api/mcp/public-config", async () => {
    const cfgRes = await api<{
      ok: boolean;
      apiUrl: string;
      scriptPath: string;
      command: string;
      args: string[];
      env: Record<string, string>;
      cursorJson: string;
      claudeDesktopJson: string;
      antigravityJson: string;
      snippets: {
        cursor: { path: string; json: string };
        claudeDesktop: { path: string; json: string };
        antigravity: { path: string; json: string };
      };
    }>(srv.baseUrl, "/api/mcp/public-config");

    expect(cfgRes.status).toBe(200);
    expect(cfgRes.body.ok).toBe(true);
    expect(cfgRes.body.apiUrl).toBe(srv.baseUrl);
    expect(cfgRes.body.command).toBe("node");
    expect(cfgRes.body.args).toEqual([cfgRes.body.scriptPath]);
    expect(fs.existsSync(cfgRes.body.scriptPath)).toBe(true);
    expect(cfgRes.body.env.THREE_PACE_API_URL).toBe(srv.baseUrl);
    expect(cfgRes.body.cursorJson).toBe(cfgRes.body.snippets.cursor.json);
    expect(cfgRes.body.claudeDesktopJson).toBe(cfgRes.body.snippets.claudeDesktop.json);
    expect(cfgRes.body.antigravityJson).toBe(cfgRes.body.snippets.antigravity.json);
    expect(cfgRes.body.snippets.cursor.json).toContain("public-mcp-server.mjs");
    expect(cfgRes.body.snippets.claudeDesktop.json).toContain("3pace");
    expect(cfgRes.body.snippets.antigravity.json).toContain("THREE_PACE_API_URL");

    // Spawn the standalone MCP server over stdio pointed at the live test server
    const child = spawn(process.execPath, [cfgRes.body.scriptPath], {
      env: {
        ...process.env,
        THREE_PACE_API_URL: srv.baseUrl,
      },
      stdio: ["pipe", "pipe", "pipe"],
    });

    let stdoutBuf = "";
    const pending = new Map<number, { resolve: (v: Record<string, unknown>) => void; reject: (e: Error) => void }>();

    child.stdout.on("data", (buf: Buffer) => {
      stdoutBuf += buf.toString("utf8");
      const lines = stdoutBuf.split("\n");
      stdoutBuf = lines.pop() ?? "";
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        const parsed = JSON.parse(trimmed) as Record<string, unknown>;
        const id = parsed.id as number | undefined;
        if (typeof id === "number" && pending.has(id)) {
          const waiter = pending.get(id)!;
          pending.delete(id);
          waiter.resolve(parsed);
        }
      }
    });

    let nextId = 1;
    const rpc = (method: string, params?: Record<string, unknown>): Promise<Record<string, unknown>> => {
      const id = nextId++;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(new Error(`MCP RPC timeout for ${method}`));
        }, 10_000);
        pending.set(id, {
          resolve: (v) => {
            clearTimeout(timer);
            resolve(v);
          },
          reject: (e) => {
            clearTimeout(timer);
            reject(e);
          },
        });
        child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, ...(params ? { params } : {}) })}\n`);
      });
    };

    try {
      // 1) initialize
      const initResp = await rpc("initialize", {
        protocolVersion: "2024-11-05",
        capabilities: {},
        clientInfo: { name: "vitest-mcp-client", version: "1.0.0" },
      });
      const initResult = initResp.result as {
        protocolVersion: string;
        serverInfo: { name: string; version: string };
        capabilities: { tools: object; resources: object };
      };
      expect(initResult.protocolVersion).toBe("2024-11-05");
      expect(initResult.serverInfo).toEqual({ name: "3pace-mcp", version: "0.3.0" });
      expect(initResult.capabilities.tools).toBeDefined();
      expect(initResult.capabilities.resources).toBeDefined();

      // Notification (no id -> no response)
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`);

      // 2) tools/list
      const toolsResp = await rpc("tools/list");
      const tools = (toolsResp.result as { tools: Array<{ name: string }> }).tools;
      const toolNames = tools.map((t) => t.name);
      expect(toolNames).toEqual(
        expect.arrayContaining([
          "three_pace_list_docs",
          "three_pace_read_doc",
          "three_pace_create_doc",
          "three_pace_append_doc",
          "three_pace_export_pdf",
          "three_pace_list_groups",
          "three_pace_read_messages",
          "three_pace_send_message",
          "three_pace_list_mini_apps",
        ]),
      );

      // 3) three_pace_create_doc
      const createResp = await rpc("tools/call", {
        name: "three_pace_create_doc",
        arguments: {
          title: "MCP Created Architecture Note",
          kind: "doc",
          content: "# Architecture\nCreated over stdio MCP.",
        },
      });
      const createText = (createResp.result as { content: Array<{ text: string }> }).content[0]!.text;
      const createdPayload = JSON.parse(createText) as { ok: boolean; doc: DocItem };
      expect(createdPayload.ok).toBe(true);
      const createdDocId = createdPayload.doc.id;

      // 4) three_pace_append_doc
      const appendResp = await rpc("tools/call", {
        name: "three_pace_append_doc",
        arguments: {
          id: createdDocId,
          heading: "Follow-up",
          content: "Appended via MCP tool.",
          dedupeKey: "mcp-followup-1",
        },
      });
      const appendPayload = JSON.parse(
        (appendResp.result as { content: Array<{ text: string }> }).content[0]!.text,
      ) as { ok: boolean; appended: boolean };
      expect(appendPayload.ok).toBe(true);
      expect(appendPayload.appended).toBe(true);

      // 5) three_pace_list_docs
      const listResp = await rpc("tools/call", {
        name: "three_pace_list_docs",
        arguments: { query: "MCP Created" },
      });
      const listPayload = JSON.parse(
        (listResp.result as { content: Array<{ text: string }> }).content[0]!.text,
      ) as { ok: boolean; docs: Array<{ id: string; title: string }> };
      expect(listPayload.ok).toBe(true);
      expect(listPayload.docs.some((d) => d.id === createdDocId)).toBe(true);

      // 6) three_pace_list_groups + three_pace_send_message + three_pace_read_messages
      const groupsResp = await rpc("tools/call", { name: "three_pace_list_groups", arguments: {} });
      const groupsPayload = JSON.parse(
        (groupsResp.result as { content: Array<{ text: string }> }).content[0]!.text,
      ) as { ok: boolean; groups: Array<{ id: string; threadId: string }> };
      expect(groupsPayload.ok).toBe(true);
      const threadId = groupsPayload.groups[0]!.threadId;

      const sendResp = await rpc("tools/call", {
        name: "three_pace_send_message",
        arguments: { threadId, text: "Hello from external MCP client!" },
      });
      expect((sendResp.result as { isError?: boolean }).isError).toBeUndefined();

      const readMsgResp = await rpc("tools/call", {
        name: "three_pace_read_messages",
        arguments: { threadId, limit: 10 },
      });
      const readMsgPayload = JSON.parse(
        (readMsgResp.result as { content: Array<{ text: string }> }).content[0]!.text,
      ) as { ok: boolean; messages: Array<{ text: string }> };
      expect(readMsgPayload.ok).toBe(true);
      expect(readMsgPayload.messages.some((m) => m.text.includes("Hello from external MCP client!"))).toBe(true);

      // 7) resources/list & resources/read (3pace://docs/<id>)
      const resListResp = await rpc("resources/list");
      const resources = (resListResp.result as { resources: Array<{ uri: string }> }).resources;
      expect(resources.some((r) => r.uri === `3pace://docs/${createdDocId}`)).toBe(true);

      const resReadResp = await rpc("resources/read", { uri: `3pace://docs/${createdDocId}` });
      const contents = (resReadResp.result as { contents: Array<{ uri: string; text: string }> }).contents;
      expect(contents[0]!.uri).toBe(`3pace://docs/${createdDocId}`);
      expect(contents[0]!.text).toContain("Created over stdio MCP.");
      expect(contents[0]!.text).toContain("Appended via MCP tool.");
    } finally {
      child.kill("SIGTERM");
    }
  });
});
