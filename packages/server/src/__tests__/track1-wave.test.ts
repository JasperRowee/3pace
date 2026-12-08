import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { DocItem } from "@3pace/shared";
import { afterEach, describe, expect, it } from "vitest";
import { type RunningThreePaceServer, startThreePaceServer } from "../index.ts";
import {
  listZipEntries,
  readZipEntryBuffer,
  resolveDocAttachmentFilePath,
  validateZipEntryPath,
} from "../runtime/archive-viewer.ts";
import { invokeRegisteredTool } from "../tool-registry.ts";

const tempDirs: string[] = [];
const runningServers: RunningThreePaceServer[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

async function api<T = Record<string, unknown>>(
  baseUrl: string,
  pathname: string,
  init?: RequestInit,
): Promise<{ status: number; body: T }> {
  const res = await fetch(`${baseUrl}${pathname}`, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      ...(init?.headers ?? {}),
    },
  });
  const body = (await res.json()) as T;
  return { status: res.status, body };
}

function createSampleZip(zipPath: string): void {
  const script = `
import sys, zipfile
zip_path = sys.argv[1]
with zipfile.ZipFile(zip_path, "w", compression=zipfile.ZIP_DEFLATED) as zf:
    zf.writestr("README.md", "# 3pace Archive\\nHello English & 中文内容\\n")
    zf.writestr("资料/报价单.txt", "产品名称,单价\\n3pace Pro,1999元\\n")
    zf.writestr("nested/config.json", '{"version": 1, "name": "demo"}')
    zf.writestr("assets/logo.png", b"\\x89PNG\\r\\n\\x1a\\n\\x00\\x00\\x00\\rIHDR")
    zf.writestr("__MACOSX/._README.md", b"junk")
    zf.writestr("资料/.DS_Store", b"junk")
`;
  execFileSync("python3", ["-c", script, zipPath], { stdio: "pipe" });
}

afterEach(async () => {
  while (runningServers.length > 0) {
    const srv = runningServers.pop()!;
    await srv.close();
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("Track 1 Wave: File/Zip Docs, Safe Archive Viewer, Batch Ops & AI Zip MCP", () => {
  it("imports .zip & .docx via import_local_files_to_docs, inspects entries via listZipEntries/API/read_doc, and blocks zip-slip", async () => {
    const dataDir = makeTempDir("3pace-track1-data-");
    const srcDir = makeTempDir("3pace-track1-src-");
    const srv = await startThreePaceServer({ port: 0, dataDir });
    runningServers.push(srv);

    const zipPath = path.join(srcDir, "项目资料包.zip");
    createSampleZip(zipPath);
    const docxPath = path.join(srcDir, "合同模板.docx");
    fs.writeFileSync(docxPath, Buffer.from("PK\x03\x04fake-docx-content"));

    // 1. Import via import_local_files_to_docs
    const importRes = invokeRegisteredTool(srv.store, {
      tool: "import_local_files_to_docs",
      args: {
        paths: [zipPath, docxPath],
        category: "归档资料",
      },
    });
    expect(importRes.ok).toBe(true);
    const importData = importRes.data as {
      ok: boolean;
      importedCount: number;
      skippedCount: number;
      docs: Array<{ id: string; title: string; kind: string; category?: string }>;
    };
    expect(importData.importedCount).toBe(2);
    expect(importData.skippedCount).toBe(0);
    expect(importData.docs.every((d) => d.kind === "file")).toBe(true);

    // Deduplication on second import
    const dedupeRes = invokeRegisteredTool(srv.store, {
      tool: "import_local_files_to_docs",
      args: { paths: [zipPath, docxPath], category: "归档资料" },
    });
    expect(dedupeRes.ok).toBe(true);
    expect((dedupeRes.data as { importedCount: number; skippedCount: number }).importedCount).toBe(0);
    expect((dedupeRes.data as { importedCount: number; skippedCount: number }).skippedCount).toBe(2);

    const zipDocSummary = importData.docs.find((d) => d.title === "项目资料包");
    expect(zipDocSummary).toBeDefined();
    const zipDoc = srv.store.getSnapshotReadOnly().docs.find((d) => d.id === zipDocSummary!.id)!;
    expect(zipDoc.kind).toBe("file");
    expect(zipDoc.fileName).toBe("项目资料包.zip");
    expect(zipDoc.fileMime).toBe("application/zip");
    expect(zipDoc.fileUrl).toMatch(/^\/api\/attachments\//);
    expect(zipDoc.fileAttachmentId).toBeTruthy();
    expect(typeof zipDoc.fileSizeBytes).toBe("number");
    expect(zipDoc.fileSizeBytes!).toBeGreaterThan(0);

    // 2. Direct archive-viewer resolution & listZipEntries (filters __MACOSX and .DS_Store)
    const resolvedZipPath = resolveDocAttachmentFilePath(dataDir, zipDoc);
    expect(resolvedZipPath).toBeTruthy();
    const entries = await listZipEntries(resolvedZipPath!);
    const entryPaths = entries.map((e) => e.path);
    expect(entryPaths).toContain("README.md");
    expect(entryPaths).toContain("资料/报价单.txt");
    expect(entryPaths).toContain("nested/config.json");
    expect(entryPaths).toContain("assets/logo.png");
    expect(entryPaths.some((p) => p.includes("__MACOSX") || p.includes(".DS_Store"))).toBe(false);

    // 3. HTTP GET /api/docs/:id/archive
    const archiveRes = await api<{
      ok: boolean;
      fileName: string;
      totalFiles: number;
      totalBytes: number;
      entries: Array<{ path: string; name: string; isDir: boolean; size: number }>;
    }>(srv.baseUrl, `/api/docs/${zipDoc.id}/archive`);
    expect(archiveRes.status).toBe(200);
    expect(archiveRes.body.ok).toBe(true);
    expect(archiveRes.body.fileName).toBe("项目资料包.zip");
    expect(archiveRes.body.totalFiles).toBe(4);
    expect(archiveRes.body.totalBytes).toBeGreaterThan(0);

    // 4. HTTP GET /api/docs/:id/archive/entry (inline & download=1)
    const entryInlineRes = await fetch(
      `${srv.baseUrl}/api/docs/${zipDoc.id}/archive/entry?path=${encodeURIComponent("资料/报价单.txt")}`,
    );
    expect(entryInlineRes.status).toBe(200);
    expect(entryInlineRes.headers.get("content-type")).toContain("text/plain");
    expect(entryInlineRes.headers.get("content-disposition")).toContain("inline");
    expect(await entryInlineRes.text()).toContain("3pace Pro,1999元");

    const entryDownloadRes = await fetch(
      `${srv.baseUrl}/api/docs/${zipDoc.id}/archive/entry?path=${encodeURIComponent("nested/config.json")}&download=1`,
    );
    expect(entryDownloadRes.status).toBe(200);
    expect(entryDownloadRes.headers.get("content-type")).toContain("application/json");
    expect(entryDownloadRes.headers.get("content-disposition")).toContain("attachment");
    expect(await entryDownloadRes.json()).toEqual({ version: 1, name: "demo" });

    // Zip-slip protection
    expect(() => validateZipEntryPath("../etc/passwd")).toThrow();
    expect(() => validateZipEntryPath("/etc/passwd")).toThrow();
    expect(() => validateZipEntryPath("foo\0bar")).toThrow();
    const zipSlipHttp = await api<{ ok: boolean; error: string }>(
      srv.baseUrl,
      `/api/docs/${zipDoc.id}/archive/entry?path=${encodeURIComponent("../etc/passwd")}`,
    );
    expect(zipSlipHttp.status).toBe(400);
    expect(zipSlipHttp.body.ok).toBe(false);

    // Direct readZipEntryBuffer MIME inference
    const pngEntry = await readZipEntryBuffer(resolvedZipPath!, "assets/logo.png");
    expect(pngEntry.mime).toBe("image/png");
    expect(pngEntry.buffer.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47]))).toBe(true);

    // 5. MCP read_doc without archiveEntryPath lists entries
    const readListRes = await api<{
      ok: boolean;
      doc: DocItem;
      archiveEntries: Array<{ path: string; name: string }>;
    }>(srv.baseUrl, "/api/tools/invoke", {
      method: "POST",
      body: JSON.stringify({
        tool: "read_doc",
        args: { docId: zipDoc.id },
      }),
    });
    expect(readListRes.status).toBe(200);
    expect(readListRes.body.ok).toBe(true);
    expect(readListRes.body.archiveEntries.map((e) => e.path)).toContain("资料/报价单.txt");

    // 6. MCP read_doc with archiveEntryPath reads text entry
    const readTextEntryRes = await api<{
      ok: boolean;
      archiveEntry: { path: string; mime: string; binary: boolean; content?: string };
    }>(srv.baseUrl, "/api/tools/invoke", {
      method: "POST",
      body: JSON.stringify({
        tool: "read_doc",
        args: { docId: zipDoc.id, archiveEntryPath: "资料/报价单.txt" },
      }),
    });
    expect(readTextEntryRes.status).toBe(200);
    expect(readTextEntryRes.body.ok).toBe(true);
    expect(readTextEntryRes.body.archiveEntry.binary).toBe(false);
    expect(readTextEntryRes.body.archiveEntry.content).toContain("3pace Pro,1999元");

    // 7. MCP read_doc with archiveEntryPath on binary entry returns metadata only
    const readBinEntryRes = await api<{
      ok: boolean;
      archiveEntry: { path: string; mime: string; size: number; binary: boolean; content?: string };
    }>(srv.baseUrl, "/api/tools/invoke", {
      method: "POST",
      body: JSON.stringify({
        tool: "read_doc",
        args: { docId: zipDoc.id, archiveEntryPath: "assets/logo.png" },
      }),
    });
    expect(readBinEntryRes.status).toBe(200);
    expect(readBinEntryRes.body.ok).toBe(true);
    expect(readBinEntryRes.body.archiveEntry.binary).toBe(true);
    expect(readBinEntryRes.body.archiveEntry.mime).toBe("image/png");
    expect(readBinEntryRes.body.archiveEntry.content).toBeUndefined();
  });

  it("supports kind='file' in POST/PATCH /api/docs and batch move_category & delete via POST /api/docs/batch", async () => {
    const dataDir = makeTempDir("3pace-track1-batch-");
    const srv = await startThreePaceServer({ port: 0, dataDir });
    runningServers.push(srv);

    // Create 3 docs including a kind="file" doc
    const d1 = await api<{ ok: boolean; doc: DocItem }>(srv.baseUrl, "/api/docs", {
      method: "POST",
      body: JSON.stringify({
        title: "设计交付包",
        kind: "file",
        fileUrl: "/api/attachments/att_123/design.zip",
        fileAttachmentId: "att_123",
        fileName: "design.zip",
        fileSizeBytes: 4096,
        fileMime: "application/zip",
      }),
    });
    expect(d1.status).toBe(200);
    expect(d1.body.ok).toBe(true);
    expect(d1.body.doc.kind).toBe("file");
    expect(d1.body.doc.fileName).toBe("design.zip");
    expect(d1.body.doc.fileMime).toBe("application/zip");
    expect(d1.body.doc.fileSizeBytes).toBe(4096);

    // Patch file doc preserves/updates fields cleanly
    const patched = await api<{ ok: boolean; doc: DocItem }>(srv.baseUrl, `/api/docs/${d1.body.doc.id}`, {
      method: "PATCH",
      body: JSON.stringify({ fileName: "design-v2.zip" }),
    });
    expect(patched.status).toBe(200);
    expect(patched.body.doc.fileName).toBe("design-v2.zip");
    expect(patched.body.doc.fileAttachmentId).toBe("att_123");

    const d2 = await api<{ ok: boolean; doc: DocItem }>(srv.baseUrl, "/api/docs", {
      method: "POST",
      body: JSON.stringify({ title: "会议纪要 A", kind: "doc", content: "hello" }),
    });
    const d3 = await api<{ ok: boolean; doc: DocItem }>(srv.baseUrl, "/api/docs", {
      method: "POST",
      body: JSON.stringify({ title: "会议纪要 B", kind: "doc", content: "world" }),
    });

    // Batch move_category
    const moveRes = await api<{ ok: boolean; updatedIds: string[]; categories: string[] }>(
      srv.baseUrl,
      "/api/docs/batch",
      {
        method: "POST",
        body: JSON.stringify({
          ids: [d1.body.doc.id, d2.body.doc.id],
          action: "move_category",
          category: "Q4 交付物",
        }),
      },
    );
    expect(moveRes.status).toBe(200);
    expect(moveRes.body.ok).toBe(true);
    expect(moveRes.body.updatedIds).toHaveLength(2);
    expect(moveRes.body.updatedIds).toContain(d1.body.doc.id);
    expect(moveRes.body.updatedIds).toContain(d2.body.doc.id);
    expect(moveRes.body.categories).toContain("Q4 交付物");

    const snapAfterMove = srv.store.getSnapshotReadOnly();
    expect(snapAfterMove.docs.find((d) => d.id === d1.body.doc.id)?.category).toBe("Q4 交付物");
    expect(snapAfterMove.docs.find((d) => d.id === d2.body.doc.id)?.category).toBe("Q4 交付物");
    expect(snapAfterMove.docs.find((d) => d.id === d3.body.doc.id)?.category).toBeUndefined();
    expect(snapAfterMove.docCategories).toContain("Q4 交付物");

    // Batch clear category with null
    const clearCatRes = await api<{ ok: boolean; updatedIds: string[] }>(srv.baseUrl, "/api/docs/batch", {
      method: "POST",
      body: JSON.stringify({
        ids: [d2.body.doc.id],
        action: "move_category",
        category: null,
      }),
    });
    expect(clearCatRes.status).toBe(200);
    expect(srv.store.getSnapshotReadOnly().docs.find((d) => d.id === d2.body.doc.id)?.category).toBeUndefined();

    // Batch delete
    const delRes = await api<{ ok: boolean; deletedIds: string[] }>(srv.baseUrl, "/api/docs/batch", {
      method: "POST",
      body: JSON.stringify({
        ids: [d1.body.doc.id, d3.body.doc.id],
        action: "delete",
      }),
    });
    expect(delRes.status).toBe(200);
    expect(delRes.body.ok).toBe(true);
    expect(delRes.body.deletedIds).toHaveLength(2);
    expect(delRes.body.deletedIds).toContain(d1.body.doc.id);
    expect(delRes.body.deletedIds).toContain(d3.body.doc.id);

    const remainingIds = srv.store.getSnapshotReadOnly().docs.map((d) => d.id);
    expect(remainingIds).not.toContain(d1.body.doc.id);
    expect(remainingIds).not.toContain(d3.body.doc.id);
    expect(remainingIds).toContain(d2.body.doc.id);
  });
});
