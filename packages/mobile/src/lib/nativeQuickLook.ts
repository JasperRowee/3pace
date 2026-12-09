import { getNativeConfig } from "../api.ts";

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

export function openNativeQuickLook(params: {
  url: string;
  filename: string;
  mimeType?: string;
  authToken?: string;
}): boolean {
  if (typeof window === "undefined" || !params.url) return false;
  const w = window as unknown as WebKitQuickLookBridge;
  const token = params.authToken ?? getNativeConfig()?.pairToken ?? "";
  try {
    if (w.webkit?.messageHandlers?.threePaceNative?.postMessage) {
      w.webkit.messageHandlers.threePaceNative.postMessage({
        type: "previewFile",
        url: params.url,
        filename: params.filename,
        mimeType: params.mimeType || "",
        authToken: token,
      });
      return true;
    }
    if (w.webkit?.messageHandlers?.threePace?.postMessage) {
      w.webkit.messageHandlers.threePace.postMessage({
        action: "previewFile",
        directQuickLook: true,
        url: params.url,
        fileName: params.filename,
        filename: params.filename,
        mimeType: params.mimeType || "",
        authToken: token,
      });
      return true;
    }
  } catch {
    return false;
  }
  return false;
}
