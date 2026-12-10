/**
 * Production loaders for UnifiedBrowser: mounted trees from the server, zip listings from the server, tar / tar.gz
 * listings streamed client-side (bodies skipped, bounded by the tarReader budgets).
 */
import type { DocItem } from "@3pace/shared";
import { desktopApi } from "../../../lib/api";
import { resolveDocAssetUrl } from "../docTemplates";
import { resolveApiUrl } from "./fileCenterApi";
import { scanTarStream, TAR_MAX_INPUT_BYTES, TarLimitError } from "./tarReader";
import type { UnifiedBrowserLoaders } from "./UnifiedBrowser";

export const defaultUnifiedLoaders: UnifiedBrowserLoaders = {
  fetchLevel: (folderId, relativePath) => desktopApi.fetchFolderLevel(folderId, relativePath),
  async listArchive(doc: DocItem, kind, signal) {
    if (kind === "zip") {
      const res = await desktopApi.listDocArchive(doc.id);
      if (!res.ok) return { ok: false, error: res.error ?? "无法解析压缩包内容" };
      return { ok: true, entries: (res.entries ?? []).map((e) => ({ path: e.path, isDir: e.isDir, size: e.size })) };
    }
    const url = resolveDocAssetUrl((doc as DocItem & { fileUrl?: string | null }).fileUrl);
    if (!url) return { ok: false, error: "找不到压缩包原文件" };
    try {
      const res = await fetch(resolveApiUrl(url), { signal });
      if (!res.ok || !res.body) return { ok: false, error: `读取失败 (${res.status})` };
      if (Number(res.headers.get("content-length") ?? "0") > TAR_MAX_INPUT_BYTES) {
        await res.body.cancel().catch(() => {});
        return { ok: false, error: "压缩包过大，请下载后用系统工具打开" };
      }
      const out = await scanTarStream(res.body, { signal });
      return {
        ok: true,
        entries: out.listing.entries.map((e) => ({ path: e.path, isDir: e.type === "dir", size: e.size })),
      };
    } catch (err) {
      if (err instanceof TarLimitError) return { ok: false, error: err.message };
      return { ok: false, error: err instanceof Error ? err.message : "无法解析压缩包内容" };
    }
  },
};

