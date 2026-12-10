import { getStoredPairToken } from "../api.ts";
import { isTrustedApiUrl, preflightTrustedFile, publicFileUrl } from "./trustedFileUrl.ts";

interface WebKitQuickLookBridge {
  webkit?: {
    messageHandlers?: {
      threePaceNative?: {
        postMessage: (payload: Record<string, unknown>) => void;
      };
      threePace?: {
        postMessage: (payload: Record<string, unknown>) => void;
      };
    };
  };
}

export const IMAGE_EXT_RE = /\.(png|jpe?g|webp|gif|heic|heif|svg|bmp|ico|avif)$/i;
export const VIDEO_EXT_RE = /\.(mp4|mov|webm|m4v|ogv)$/i;
export const AUDIO_EXT_RE = /\.(mp3|wav|m4a|ogg|aac|flac)$/i;
export const ARCHIVE_EXT_RE = /\.(zip|tar|tgz|tar\.gz|gz)$/i;
export const PDF_EXT_RE = /\.pdf$/i;
export const OFFICE_EXT_RE = /\.(docx?|xlsx?|pptx?|rtf|pages|key|numbers|odt|ods|odp)$/i;
export const OFFICE_HTML_PREVIEW_EXT_RE = /\.(docx?|pptx?)$/i;
export const QUICKLOOK_NATIVE_EXT_RE = /\.(pdf|docx?|xlsx?|pptx?|rtf|pages|key|numbers)$/i;

export type UnifiedFilePreviewKind =
  | "image"
  | "video"
  | "audio"
  | "pdf"
  | "office"
  | "archive"
  | "text"
  | "binary";

const TEXT_EXT_RE =
  /\.(md|markdown|txt|json|csv|tsv|xml|html?|css|scss|js|jsx|mjs|cjs|ts|tsx|py|rs|go|java|c|cpp|h|hpp|sh|zsh|bash|yaml|yml|toml|sql|log|ini|env)$/i;

export function classifyUnifiedPreviewKind(
  name: string,
  mimeType = "",
  kindHint?: string,
): UnifiedFilePreviewKind {
  const m = (mimeType || "").toLowerCase();
  const n = (name || "").trim();
  if (kindHint === "image" || m.startsWith("image/") || IMAGE_EXT_RE.test(n)) return "image";
  if (m.startsWith("video/") || VIDEO_EXT_RE.test(n)) return "video";
  if (m.startsWith("audio/") || AUDIO_EXT_RE.test(n)) return "audio";
  if (m === "application/pdf" || PDF_EXT_RE.test(n)) return "pdf";
  if (
    ARCHIVE_EXT_RE.test(n) ||
    m === "application/zip" ||
    m === "application/x-tar" ||
    m === "application/gzip" ||
    m === "application/x-gzip"
  ) {
    return "archive";
  }
  if (
    OFFICE_EXT_RE.test(n) ||
    m.includes("wordprocessingml") ||
    m.includes("spreadsheetml") ||
    m.includes("presentationml") ||
    m === "application/msword" ||
    m === "application/vnd.ms-excel" ||
    m === "application/vnd.ms-powerpoint" ||
    m === "application/rtf" ||
    m === "text/rtf"
  ) {
    return "office";
  }
  if (
    m.startsWith("text/") ||
    m.includes("json") ||
    m.includes("xml") ||
    m.includes("yaml") ||
    m.includes("javascript") ||
    TEXT_EXT_RE.test(n)
  ) {
    return "text";
  }
  return "binary";
}

export function isQuickLookPreferredFile(name: string, mimeType = ""): boolean {
  const m = (mimeType || "").toLowerCase();
  const n = (name || "").trim();
  return (
    QUICKLOOK_NATIVE_EXT_RE.test(n) ||
    m === "application/pdf" ||
    m.includes("wordprocessingml") ||
    m.includes("spreadsheetml") ||
    m.includes("presentationml") ||
    m === "application/msword" ||
    m === "application/vnd.ms-excel" ||
    m === "application/vnd.ms-powerpoint" ||
    m === "application/rtf" ||
    m === "text/rtf"
  );
}

export function isOfficeHtmlPreviewable(name: string, mimeType = ""): boolean {
  const m = (mimeType || "").toLowerCase();
  const n = (name || "").trim();
  return (
    OFFICE_HTML_PREVIEW_EXT_RE.test(n) ||
    m.includes("wordprocessingml") ||
    m.includes("presentationml") ||
    m === "application/msword" ||
    m === "application/vnd.ms-powerpoint"
  );
}

export function hasNativeQuickLookBridge(): boolean {
  if (typeof window === "undefined") return false;
  const w = window as unknown as WebKitQuickLookBridge;
  return Boolean(
    w.webkit?.messageHandlers?.threePaceNative?.postMessage ||
      w.webkit?.messageHandlers?.threePace?.postMessage,
  );
}

export interface NativeBridgeResult {
  ok: boolean;
  error?: string;
}

export const NATIVE_UNTRUSTED_FILE_ERROR = "外部或非 3pace 文件地址不支持系统预览，请下载后查看";

/**
 * Track 9 · native QuickLook follows the trustedFileUrl.ts rule: only the paired server's exact origin + a trusted
 * file API route is handed to the bridge, as a token-free URL; the pair token travels only as `authToken`.
 * Anything else (third-party host, other port, non-file path, blob:/data:) is refused — nothing is posted.
 */
export function openNativeQuickLook(params: {
  url: string;
  filename: string;
  mimeType?: string;
  apiBase: string;
  authToken?: string;
}): NativeBridgeResult {
  if (typeof window === "undefined" || !params.url) return { ok: false, error: "无法调用系统 QuickLook 预览" };
  const w = window as unknown as WebKitQuickLookBridge;
  const url = publicFileUrl(params.url, params.apiBase);
  if (!url || !isTrustedApiUrl(url, params.apiBase)) return { ok: false, error: NATIVE_UNTRUSTED_FILE_ERROR };
  const token = params.authToken ?? getStoredPairToken();
  const auth = token ? { authToken: token } : {};
  try {
    if (w.webkit?.messageHandlers?.threePaceNative?.postMessage) {
      w.webkit.messageHandlers.threePaceNative.postMessage({
        type: "previewFile",
        url,
        filename: params.filename,
        mimeType: params.mimeType || "",
        // the native side must not follow a redirect while carrying authToken
        disallowCredentialRedirect: true,
        ...auth,
      });
      return { ok: true };
    }
    if (w.webkit?.messageHandlers?.threePace?.postMessage) {
      w.webkit.messageHandlers.threePace.postMessage({
        action: "previewFile",
        directQuickLook: true,
        url,
        fileName: params.filename,
        filename: params.filename,
        mimeType: params.mimeType || "",
        disallowCredentialRedirect: true,
        ...auth,
      });
      return { ok: true };
    }
  } catch {
    return { ok: false, error: "无法调用系统 QuickLook 预览" };
  }
  return { ok: false, error: "无法调用系统 QuickLook 预览" };
}

/**
 * `openNativeQuickLook` behind a web-side pre-check: same-origin + trusted path (as above), then a credentialed
 * HEAD with `redirect: "error"`; a redirecting URL (e.g. 302 to another port) is refused before the bridge call.
 */
export const QUICKLOOK_CANCELLED_ERROR = "预览已取消";

export async function openNativeQuickLookChecked(
  params: Parameters<typeof openNativeQuickLook>[0] & { signal?: AbortSignal },
): Promise<NativeBridgeResult> {
  const { signal, ...open } = params;
  if (typeof window === "undefined" || !open.url) return { ok: false, error: "无法调用系统 QuickLook 预览" };
  const url = publicFileUrl(open.url, open.apiBase);
  if (!url || !isTrustedApiUrl(url, open.apiBase)) return { ok: false, error: NATIVE_UNTRUSTED_FILE_ERROR };
  if (signal?.aborted) return { ok: false, error: QUICKLOOK_CANCELLED_ERROR };
  const pre = await preflightTrustedFile(url, open.apiBase, signal);
  // the preview was closed / switched while the preflight was in flight: never open the stale file
  if (signal?.aborted) return { ok: false, error: QUICKLOOK_CANCELLED_ERROR };
  if (!pre.ok) return { ok: false, error: pre.error };
  return openNativeQuickLook({ ...open, url });
}
