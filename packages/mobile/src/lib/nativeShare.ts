import { getAuthHeaders, getStoredPairToken } from "../api.ts";
import { credentialedFileUrl, isTrustedApiUrl, preflightTrustedFile, publicFileUrl, trustedFileFetch } from "./trustedFileUrl.ts";

export interface ExternalShareOptions {
  title?: string;
  text?: string;
  fileUrl?: string;
  fileName?: string;
  mimeType?: string;
  apiBase?: string;
}

export interface ExternalShareResult {
  ok: boolean;
  method?: "files" | "text" | "clipboard";
  cancelled?: boolean;
  message?: string;
}

function appendQueryParam(url: string, key: string, value: string): string {
  if (!url || url.startsWith("data:") || url.startsWith("blob:")) return url;
  try {
    const parsed = new URL(url, typeof window !== "undefined" ? window.location.origin : "http://127.0.0.1");
    if (!parsed.searchParams.has(key)) {
      parsed.searchParams.set(key, value);
    }
    if (/^https?:\/\//i.test(url)) {
      return parsed.toString();
    }
    return `${parsed.pathname}${parsed.search}${parsed.hash}`;
  } catch {
    if (new RegExp(`[?&]${key}=`).test(url)) return url;
    const sep = url.includes("?") ? "&" : "?";
    return `${url}${sep}${encodeURIComponent(key)}=${encodeURIComponent(value)}`;
  }
}

export function resolveAbsoluteFileUrl(rawUrl: string | undefined, apiBase: string): string {
  if (!rawUrl) return "";
  if (rawUrl.startsWith("data:") || rawUrl.startsWith("blob:")) return rawUrl;
  return /^https?:\/\//i.test(rawUrl)
    ? rawUrl
    : `${apiBase.replace(/\/+$/, "")}${rawUrl.startsWith("/") ? rawUrl : `/${rawUrl}`}`;
}

/**
 * THE trusted paired-API check lives in `trustedFileUrl.ts` (Track 9: canonical origin, no userinfo, `/api/` path);
 * re-exported here for existing callers. Only such urls may receive the pair token (query or Bearer header).
 */
export { isTrustedApiUrl };

/** Bearer header for a fetch to `url` — empty unless the url is the trusted paired API. */
export function pairAuthHeadersFor(rawUrl: string | undefined, apiBase: string): Record<string, string> {
  return rawUrl && isTrustedApiUrl(rawUrl, apiBase) ? getAuthHeaders() : {};
}

/** Element URL for a file: the pair token is added only for the paired server's own file routes. */
export function resolveMobileFileUrl(rawUrl: string | undefined, apiBase: string): string {
  const abs = resolveAbsoluteFileUrl(rawUrl, apiBase);
  if (!abs || abs.startsWith("data:") || abs.startsWith("blob:")) return abs;
  return credentialedFileUrl(abs, apiBase);
}

export function buildMobileDownloadUrl(rawUrl: string | undefined, apiBase: string): string {
  const abs = resolveAbsoluteFileUrl(rawUrl, apiBase);
  if (!abs) return "";
  if (abs.startsWith("data:") || abs.startsWith("blob:")) return abs;
  return credentialedFileUrl(appendQueryParam(abs, "download", "1"), apiBase);
}

async function copyTextFallback(text: string): Promise<boolean> {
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
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.focus();
      ta.select();
      const ok = document.execCommand("copy");
      document.body.removeChild(ta);
      return ok;
    }
  } catch {
    // ignore
  }
  return false;
}

function isAbortError(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "name" in err &&
    (err as { name?: unknown }).name === "AbortError"
  );
}

/**
 * Triggers native mobile system share sheet (iOS UIActivityViewController / Android ShareSheet)
 * for Telegram, WhatsApp, WeChat, AirDrop, Save to Files, etc.
 */
export async function shareExternally(options: ExternalShareOptions): Promise<ExternalShareResult> {
  const { title, text, fileUrl, fileName, mimeType, apiBase = "" } = options;
  const resolvedUrl = fileUrl ? resolveMobileFileUrl(fileUrl, apiBase) : "";

  // 0. Native iOS share bridge (WKWebView UIActivityViewController)
  if (typeof window !== "undefined") {
    const nativeShare = (
      window as unknown as {
        webkit?: {
          messageHandlers?: {
            threePaceShare?: { postMessage: (p: unknown) => void };
          };
        };
      }
    ).webkit?.messageHandlers?.threePaceShare;
    if (nativeShare) {
      // Same rule as trustedFileUrl.ts: the native side only ever gets a token-free URL of the paired server's own
      // file routes, plus the pair token as `authToken`. External / cross-port / non-file URLs are refused.
      const nativeUrl = fileUrl ? publicFileUrl(resolveAbsoluteFileUrl(fileUrl, apiBase), apiBase) : "";
      if (fileUrl && (!nativeUrl || !isTrustedApiUrl(nativeUrl, apiBase))) {
        return { ok: false, message: "外部或非 3pace 文件地址不支持系统分享" };
      }
      if (nativeUrl) {
        // credentialed HEAD with redirect:"error": a redirecting file URL is never handed to the native side
        const pre = await preflightTrustedFile(nativeUrl, apiBase);
        if (!pre.ok) return { ok: false, message: pre.error };
      }
      const token = nativeUrl ? getStoredPairToken() : "";
      nativeShare.postMessage({
        action: nativeUrl ? "shareFile" : "shareText",
        url: nativeUrl || undefined,
        fileName: fileName || title || "file",
        mimeType,
        text,
        title,
        ...(nativeUrl ? { disallowCredentialRedirect: true } : {}),
        ...(token ? { authToken: token } : {}),
      });
      return { ok: true, method: nativeUrl ? "files" : "text", message: "正在打开系统分享…" };
    }
  }

  const hasWebShare = typeof navigator !== "undefined" && typeof navigator.share === "function";

  // 1. Try native file share when a file URL is present
  if (resolvedUrl && hasWebShare) {
    try {
      const res = await trustedFileFetch(resolvedUrl, { apiBase });
      if (res.ok) {
        const blob = await res.blob();
        const effectiveName = (fileName || title || "file").trim() || "file";
        const effectiveType = blob.type || mimeType || "application/octet-stream";
        const file = new File([blob], effectiveName, { type: effectiveType });
        const filePayload: ShareData = {
          files: [file],
          title: title || effectiveName,
          ...(text ? { text } : {}),
        };
        const canShareFiles =
          typeof navigator.canShare === "function" ? navigator.canShare({ files: [file] }) : true;
        if (canShareFiles) {
          await navigator.share(filePayload);
          return { ok: true, method: "files", message: "已调起系统分享" };
        }
      }
    } catch (err) {
      if (isAbortError(err)) {
        return { ok: false, cancelled: true };
      }
      // Fall through to text/url share or clipboard fallback
    }
  }

  // 2. Fall back to native text / URL share
  // a URL handed to other apps never carries the pair token
  const publicUrl = resolvedUrl ? publicFileUrl(resolvedUrl, apiBase) : "";
  const shareableHttpUrl = /^https?:\/\//i.test(publicUrl) ? publicUrl : undefined;
  const shareText = text?.trim() || undefined;
  const shareTitle = title?.trim() || fileName?.trim() || undefined;

  if (hasWebShare && (shareTitle || shareText || shareableHttpUrl)) {
    try {
      await navigator.share({
        ...(shareTitle ? { title: shareTitle } : {}),
        ...(shareText ? { text: shareText } : {}),
        ...(shareableHttpUrl ? { url: shareableHttpUrl } : {}),
      });
      return { ok: true, method: "text", message: "已调起系统分享" };
    } catch (err) {
      if (isAbortError(err)) {
        return { ok: false, cancelled: true };
      }
      // Fall through to clipboard fallback
    }
  }

  // 3. Final fallback: copy text or link to clipboard
  const clipboardPayload = [shareText, shareableHttpUrl].filter(Boolean).join("\n") || shareTitle || "";
  if (clipboardPayload) {
    const copied = await copyTextFallback(clipboardPayload);
    if (copied) {
      return { ok: true, method: "clipboard", message: "已复制内容，可粘贴到其他应用" };
    }
  }

  return { ok: false, message: "当前环境暂不支持系统分享" };
}
