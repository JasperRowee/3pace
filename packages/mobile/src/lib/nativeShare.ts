import { appendAuthTokenToUrl, getAuthHeaders } from "../api.ts";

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

export function resolveMobileFileUrl(rawUrl: string | undefined, apiBase: string): string {
  const abs = resolveAbsoluteFileUrl(rawUrl, apiBase);
  if (!abs || abs.startsWith("data:") || abs.startsWith("blob:")) return abs;
  if (/[?&]token=/.test(abs)) return abs;
  return appendAuthTokenToUrl(abs);
}

export function buildMobileDownloadUrl(rawUrl: string | undefined, apiBase: string): string {
  const abs = resolveAbsoluteFileUrl(rawUrl, apiBase);
  if (!abs) return "";
  if (abs.startsWith("data:") || abs.startsWith("blob:")) return abs;
  const withDownload = appendQueryParam(abs, "download", "1");
  if (/[?&]token=/.test(withDownload)) return withDownload;
  return appendAuthTokenToUrl(withDownload);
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
      nativeShare.postMessage({
        action: resolvedUrl ? "shareFile" : "shareText",
        url: resolvedUrl || undefined,
        fileName: fileName || title || "file",
        mimeType,
        text,
        title,
      });
      return { ok: true, method: "files", message: "正在打开系统分享…" };
    }
  }

  const hasWebShare = typeof navigator !== "undefined" && typeof navigator.share === "function";

  // 1. Try native file share when a file URL is present
  if (resolvedUrl && hasWebShare) {
    try {
      const fetchHeaders =
        resolvedUrl.startsWith("data:") || resolvedUrl.startsWith("blob:")
          ? undefined
          : { ...getAuthHeaders() };
      const res = await fetch(resolvedUrl, fetchHeaders ? { headers: fetchHeaders } : undefined);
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
  const shareableHttpUrl = /^https?:\/\//i.test(resolvedUrl) ? resolvedUrl : undefined;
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
