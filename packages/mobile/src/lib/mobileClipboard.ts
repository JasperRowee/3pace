import type { DocItem, SheetTab } from "@3pace/shared";
import { getStoredPairToken } from "../api.ts";
import { evaluateSheetCell } from "../format.ts";
import { resolveAbsoluteFileUrl, resolveMobileFileUrl } from "./nativeShare.ts";
import { credentialedFileUrl, isTrustedApiUrl, publicFileUrl, trustedFileFetch } from "./trustedFileUrl.ts";

export interface MobileClipboardItem {
  url: string;
  mimeType?: string;
  fileName?: string;
  fallbackText?: string;
}

export interface MobileClipboardResult {
  ok: boolean;
  count: number;
  error?: string;
}

interface NativeClipboardBridge {
  available?: boolean;
  copyFile: (payload: {
    url: string;
    mimeType?: string;
    fileName?: string;
    authToken?: string;
  }) => Promise<{ ok?: boolean; count?: number; error?: string }>;
  copyFiles: (
    payload:
      | Array<{ url: string; mimeType?: string; fileName?: string; authToken?: string }>
      | {
          items: Array<{ url: string; mimeType?: string; fileName?: string; authToken?: string }>;
          authToken?: string;
        },
  ) => Promise<{ ok?: boolean; count?: number; error?: string }>;
}

function getNativeClipboardBridge(): NativeClipboardBridge | null {
  if (typeof window === "undefined") return null;
  const bridge = (
    window as unknown as {
      threePaceNativeClipboard?: NativeClipboardBridge;
    }
  ).threePaceNativeClipboard;
  return bridge?.available ? bridge : null;
}

const IMAGE_EXT_RE = /\.(png|jpe?g|gif|webp|bmp|ico|avif|heic|heif)$/i;
const TEXT_EXT_RE =
  /\.(txt|md|markdown|csv|tsv|json|xml|yaml|yml|html?|css|js|jsx|ts|tsx|py|rs|go|java|c|cpp|h|sh|log|sql|toml|ini)$/i;

function isImageItem(item: MobileClipboardItem): boolean {
  const mime = (item.mimeType || "").toLowerCase();
  if (mime.startsWith("image/")) return true;
  return Boolean(item.fileName && IMAGE_EXT_RE.test(item.fileName));
}

function isTextLikeItem(item: MobileClipboardItem): boolean {
  const mime = (item.mimeType || "").toLowerCase();
  if (mime.startsWith("text/") || mime === "application/json" || mime.includes("xml") || mime.includes("yaml")) {
    return true;
  }
  return Boolean(item.fileName && TEXT_EXT_RE.test(item.fileName));
}

async function copyTextToBrowserClipboard(text: string): Promise<boolean> {
  if (!text) return false;
  try {
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fall through to execCommand fallback
  }
  try {
    if (typeof document !== "undefined") {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.setAttribute("readonly", "true");
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      ta.style.left = "-9999px";
      document.body.appendChild(ta);
      ta.focus();
      ta.select();
      const ok = document.execCommand("copy");
      document.body.removeChild(ta);
      return ok;
    }
  } catch {
    // Ignore
  }
  return false;
}

async function convertImageBlobToPng(blob: Blob): Promise<Blob | null> {
  if (blob.type === "image/png") return blob;
  if (typeof document === "undefined" || typeof createImageBitmap !== "function") return null;
  try {
    const bitmap = await createImageBitmap(blob);
    const canvas = document.createElement("canvas");
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    ctx.drawImage(bitmap, 0, 0);
    bitmap.close();
    return await new Promise<Blob | null>((resolve) => canvas.toBlob((b) => resolve(b), "image/png"));
  } catch {
    return null;
  }
}

/**
 * Copies one or more files/docs/images to the system clipboard.
 * - Inside the iOS native ThreePace app: uses `window.threePaceNativeClipboard.copyFiles(...)`
 *   to write UIImage / UTType data directly into `UIPasteboard.general`.
 * - In regular mobile browsers: falls back to Web Clipboard API (`navigator.clipboard.write` / `writeText`).
 */
export async function copyMobileFilesToClipboard(
  items: MobileClipboardItem[],
  options?: { apiBase?: string },
): Promise<MobileClipboardResult> {
  if (!Array.isArray(items) || items.length === 0) {
    return { ok: false, count: 0, error: "没有可复制的内容" };
  }

  const apiBase = options?.apiBase ?? "";
  const authToken = getStoredPairToken();
  const bridge = getNativeClipboardBridge();

  // Separate URL-backed items from text-only items
  const urlItems = items
    .map((item) => {
      const resolvedUrl = item.url ? resolveAbsoluteFileUrl(item.url, apiBase) : "";
      return {
        ...item,
        resolvedUrl,
      };
    })
    .filter((item) => Boolean(item.resolvedUrl));

  // 1. iOS Native Clipboard Bridge for URL-backed files/images/PDFs
  if (bridge && urlItems.length > 0 && urlItems.length === items.length) {
    try {
      // the native side attaches the token to its own download: only hand it over when every URL is a trusted
      // file route of the paired server
      const allTrusted = urlItems.every((item) => isTrustedApiUrl(item.resolvedUrl, apiBase));
      const nativeToken = allTrusted ? authToken : "";
      const payloadItems = urlItems.map((item) => ({
        url: publicFileUrl(item.resolvedUrl, apiBase),
        mimeType: item.mimeType,
        fileName: item.fileName,
      }));
      const res =
        payloadItems.length === 1
          ? await bridge.copyFile({
              ...payloadItems[0]!,
              authToken: nativeToken || undefined,
            })
          : await bridge.copyFiles({
              items: payloadItems,
              authToken: nativeToken || undefined,
            });
      if (res?.ok) {
        return { ok: true, count: Number(res.count ?? payloadItems.length) };
      }
      // If native bridge failed, fall through to browser fallback below
    } catch {
      // Fall through to browser fallback
    }
  }

  // 2. Browser Clipboard API: try rich ClipboardItem for single image/file
  if (
    items.length === 1 &&
    items[0]!.url &&
    typeof navigator !== "undefined" &&
    typeof navigator.clipboard?.write === "function" &&
    typeof ClipboardItem !== "undefined"
  ) {
    const first = items[0]!;
    const authedUrl = resolveMobileFileUrl(first.url, apiBase);
    if (isImageItem(first)) {
      try {
        const res = await trustedFileFetch(authedUrl, { apiBase });
        if (res.ok) {
          const blob = await res.blob();
          const pngBlob = (await convertImageBlobToPng(blob)) ?? blob;
          const mime = pngBlob.type || "image/png";
          await navigator.clipboard.write([new ClipboardItem({ [mime]: pngBlob })]);
          return { ok: true, count: 1 };
        }
      } catch {
        // Fall through to text fallback
      }
    }
  }

  // 3. Text-like single item: fetch text body if no fallbackText
  if (items.length === 1 && items[0]!.url && isTextLikeItem(items[0]!) && !items[0]!.fallbackText) {
    try {
      const authedUrl = resolveMobileFileUrl(items[0]!.url, apiBase);
      const res = await trustedFileFetch(authedUrl, { apiBase });
      if (res.ok) {
        const txt = await res.text();
        if (txt) {
          const ok = await copyTextToBrowserClipboard(txt);
          if (ok) return { ok: true, count: 1 };
        }
      }
    } catch {
      // Fall through
    }
  }

  // 4. Text / fallbackText / URL clipboard copy
  const textParts = items
    .map((item) => {
      if (item.fallbackText && item.fallbackText.trim()) return item.fallbackText;
      if (item.url) {
        // copied text leaves the app: never include the pair token
        const resolved = publicFileUrl(resolveMobileFileUrl(item.url, apiBase), apiBase);
        return resolved || item.fileName || "";
      }
      return item.fileName || "";
    })
    .filter(Boolean);

  if (textParts.length > 0) {
    const joined = textParts.join("\n\n");
    const ok = await copyTextToBrowserClipboard(joined);
    if (ok) {
      return { ok: true, count: items.length };
    }
  }

  return { ok: false, count: 0, error: "复制失败，当前环境不支持剪贴板写入" };
}

/**
 * Opens or downloads a document's PDF export via `/api/docs/:docId/export?format=pdf`.
 */
export function openDocExportPdf(docId: string, apiBase = ""): void {
  if (!docId) return;
  const cleanedBase = apiBase.replace(/\/+$/, "");
  const rawUrl = `${cleanedBase}/api/docs/${encodeURIComponent(docId)}/export?format=pdf`;
  const url = credentialedFileUrl(rawUrl, apiBase);
  if (typeof window === "undefined") return;
  const opened = window.open(url, "_blank", "noopener,noreferrer");
  if (!opened && typeof document !== "undefined") {
    const a = document.createElement("a");
    a.href = url;
    a.target = "_blank";
    a.rel = "noopener noreferrer";
    a.click();
  }
}

export function formatSheetTabsAsTsv(tabs: SheetTab[]): string {
  if (!tabs || tabs.length === 0) return "";
  return tabs
    .map((tab) => {
      const header = tabs.length > 1 ? `# ${tab.title}\n` : "";
      const body = tab.rows
        .map((row) => row.map((cell) => evaluateSheetCell(cell, tab.rows)).join("\t"))
        .join("\n");
      return `${header}${body}`;
    })
    .join("\n\n");
}

/**
 * Builds a `MobileClipboardItem` from a `DocItem` so PDFs/files copy natively as files
 * while docs/sheets/code copy as text or exported files.
 */
export function buildDocClipboardItem(
  doc: DocItem,
  apiBase = "",
  overrides?: { content?: string; sheets?: SheetTab[] },
): MobileClipboardItem {
  if (doc.kind === "pdf") {
    const rawPdf =
      doc.pdfUrl ||
      (doc.pdfAttachmentId ? `/api/files/raw?attachmentId=${encodeURIComponent(doc.pdfAttachmentId)}` : "");
    return {
      url: rawPdf ? resolveAbsoluteFileUrl(rawPdf, apiBase) : "",
      mimeType: "application/pdf",
      fileName: doc.pdfFileName || `${(doc.title || "document").trim()}.pdf`,
      fallbackText: rawPdf ? publicFileUrl(resolveAbsoluteFileUrl(rawPdf, apiBase), apiBase) : doc.title,
    };
  }
  if (doc.kind === "sheet") {
    const sheets = overrides?.sheets ?? doc.sheets ?? [];
    const tsv = formatSheetTabsAsTsv(sheets);
    if (tsv.trim()) {
      return {
        url: "",
        mimeType: "text/tab-separated-values",
        fileName: `${(doc.title || "sheet").trim()}.tsv`,
        fallbackText: tsv,
      };
    }
    const base = apiBase.replace(/\/+$/, "");
    return {
      url: `${base}/api/docs/${encodeURIComponent(doc.id)}/export-xlsx?download=1`,
      mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      fileName: `${(doc.title || "sheet").trim()}.xlsx`,
      fallbackText: doc.title,
    };
  }
  const textContent = (overrides?.content ?? doc.content ?? "").trim();
  if (textContent) {
    return {
      url: "",
      mimeType: "text/markdown",
      fileName: `${(doc.title || "doc").trim()}.md`,
      fallbackText: textContent,
    };
  }
  const base = apiBase.replace(/\/+$/, "");
  return {
    url: `${base}/api/docs/${encodeURIComponent(doc.id)}/export?format=pdf`,
    mimeType: "application/pdf",
    fileName: `${(doc.title || "document").trim()}.pdf`,
    fallbackText: doc.title,
  };
}
