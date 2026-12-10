import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AppBootstrapSnapshot, DocItem, UnifiedDocPage } from "@3pace/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MAX_UNIFIED_DOC_PAGES, sanitizeUnifiedPages } from "./crud-studio.ts";
import { type RunningThreePaceServer, startThreePaceServer } from "./index.ts";

describe("unified multi-page docs (unifiedPages)", () => {
  let tmpDir: string;
  let srv: RunningThreePaceServer;

  beforeEach(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "3pace-unified-pages-test-"));
    srv = await startThreePaceServer({ port: 0, host: "127.0.0.1", dataDir: tmpDir });
  });

  afterEach(async () => {
    await srv.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  async function api<T = Record<string, unknown>>(pathname: string, init?: RequestInit): Promise<{ status: number; body: T }> {
    const res = await fetch(`${srv.baseUrl}${pathname}`, {
      ...init,
      headers: {
        "Content-Type": "application/json",
        Origin: "http://localhost:15300",
        ...(init?.headers ?? {}),
      },
    });
    const body = (await res.json()) as T;
    return { status: res.status, body };
  }

  it("creates, patches, persists, and reads back a doc with doc + sheet + pdf unifiedPages", async () => {
    const initialPages: UnifiedDocPage[] = [
      {
        id: "page_intro",
        kind: "doc",
        title: "项目综述",
        content: "# 概述\n这是第一页正文。",
        icon: "FileText",
        subtitle: "核心摘要",
        updatedAt: 1700000001000,
      },
      {
        id: "page_budget",
        kind: "sheet",
        title: "预算表",
        sheets: [
          {
            id: "tab_1",
            title: "Q1",
            frozenRows: 1,
            frozenCols: 0,
            colWidths: { 0: 140 },
            rows: [[{ raw: "项目" }, { raw: "金额" }], [{ raw: "服务器" }, { raw: "1200" }]],
          },
        ],
        updatedAt: 1700000002000,
      },
      {
        id: "page_contract",
        kind: "pdf",
        title: "合同扫描件",
        sourceDocId: "doc_pdf_src",
        pdfUrl: "/api/attachments/att_123-contract.pdf",
        pdfFileName: "contract.pdf",
        pdfSizeBytes: 204800,
        updatedAt: 1700000003000,
      },
    ];

    const created = await api<{ ok: boolean; doc: DocItem }>("/api/docs", {
      method: "POST",
      body: JSON.stringify({
        title: "Q1 统一文档",
        kind: "doc",
        content: "主文档内容",
        unifiedPages: initialPages,
      }),
    });

    expect(created.status).toBe(200);
    expect(created.body.ok).toBe(true);
    const docId = created.body.doc.id;
    expect(created.body.doc.unifiedPages).toHaveLength(3);
    expect(created.body.doc.unifiedPages?.[0]?.kind).toBe("doc");
    expect(created.body.doc.unifiedPages?.[1]?.sheets?.[0]?.rows[1]?.[1]?.raw).toBe("1200");
    expect(created.body.doc.unifiedPages?.[2]?.pdfFileName).toBe("contract.pdf");

    // GET /api/docs/:docId returns persisted unifiedPages
    const fetched = await api<{ ok: boolean; doc: DocItem }>(`/api/docs/${docId}`);
    expect(fetched.status).toBe(200);
    expect(fetched.body.doc.unifiedPages).toEqual(initialPages);

    // GET /api/bootstrap includes unifiedPages
    const boot = await api<AppBootstrapSnapshot>("/api/bootstrap");
    expect(boot.status).toBe(200);
    const bootDoc = boot.body.docs.find((d) => d.id === docId);
    expect(bootDoc?.unifiedPages).toHaveLength(3);
    expect(bootDoc?.unifiedPages?.[2]?.pdfSizeBytes).toBe(204800);

    // PATCH /api/docs/:docId updates unifiedPages (adds a pdf_template page and edits doc page)
    const updatedPages: UnifiedDocPage[] = [
      { ...initialPages[0]!, content: "# 概述\n已更新的正文内容。" },
      initialPages[1]!,
      initialPages[2]!,
      {
        id: "page_invoice",
        kind: "pdf_template",
        title: "发票模板",
        content: "<div>Invoice</div>",
        coverId: "cover_blue",
      },
    ];
    const patched = await api<{ ok: boolean; doc: DocItem }>(`/api/docs/${docId}`, {
      method: "PATCH",
      body: JSON.stringify({ unifiedPages: updatedPages }),
    });
    expect(patched.status).toBe(200);
    expect(patched.body.ok).toBe(true);
    expect(patched.body.doc.unifiedPages).toHaveLength(4);
    expect(patched.body.doc.unifiedPages?.[0]?.content).toContain("已更新的正文内容");
    expect(patched.body.doc.unifiedPages?.[3]?.kind).toBe("pdf_template");
    expect(patched.body.doc.unifiedPages?.[3]?.coverId).toBe("cover_blue");

    // Read back after PATCH
    const refetched = await api<{ ok: boolean; doc: DocItem }>(`/api/docs/${docId}`);
    expect(refetched.status).toBe(200);
    expect(refetched.body.doc.unifiedPages).toHaveLength(4);
  });

  it("sanitizes unifiedPages (caps at max 50, drops invalid kinds, dedupes ids) and leaves legacy docs untouched", async () => {
    // Unit check on sanitizer
    const oversized = Array.from({ length: MAX_UNIFIED_DOC_PAGES + 15 }, (_, i) => ({
      id: i < 2 ? "dup_id" : `p_${i}`,
      kind: i === 5 ? "invalid_kind" : "doc",
      title: `Page ${i}`,
      content: `Body ${i}`,
    }));
    const sanitized = sanitizeUnifiedPages(oversized)!;
    expect(sanitized).toHaveLength(MAX_UNIFIED_DOC_PAGES);
    expect(sanitized.every((p) => p.kind === "doc")).toBe(true);
    expect(new Set(sanitized.map((p) => p.id)).size).toBe(MAX_UNIFIED_DOC_PAGES);

    // Single-page doc without unifiedPages keeps unifiedPages undefined
    const plain = await api<{ ok: boolean; doc: DocItem }>("/api/docs", {
      method: "POST",
      body: JSON.stringify({ title: "普通单页文档", kind: "doc", content: "Hello" }),
    });
    expect(plain.status).toBe(200);
    expect(plain.body.doc.unifiedPages).toBeUndefined();

    // Non-array unifiedPages on PATCH returns 400
    const badPatch = await api<{ ok: boolean; error?: string }>(`/api/docs/${plain.body.doc.id}`, {
      method: "PATCH",
      body: JSON.stringify({ unifiedPages: "not-an-array" }),
    });
    expect(badPatch.status).toBe(400);
  });
});
