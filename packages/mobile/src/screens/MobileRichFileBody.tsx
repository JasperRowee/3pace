import React, { useCallback, useEffect, useRef, useState } from "react";
import { MobileArchivePreview } from "./MobileFilePreviewSheet.tsx";
import {
  Archive,
  Download,
  Eye,
  FileText,
  Folder,
  Loader2,
  Music2,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { MobilePdfViewer } from "../components/MobilePdfViewer.tsx";
import { downloadTrustedFile, useTrustedFileSrc } from "../lib/trustedFileBlob.ts";
import { publicFileUrl, trustedFileFetch } from "../lib/trustedFileUrl.ts";
import {
  classifyUnifiedPreviewKind,
  hasNativeQuickLookBridge,
  isOfficeHtmlPreviewable,
  isQuickLookPreferredFile,
  openNativeQuickLookChecked,
  type UnifiedFilePreviewKind,
} from "../lib/nativeQuickLook.ts";

export interface ArchiveEntryItem {
  name: string;
  path?: string;
  size?: number;
  isDir?: boolean;
}

export interface MobileRichFileBodyProps {
  apiBase: string;
  fileName: string;
  mimeType?: string;
  kindHint?: string;
  rawUrl: string;
  downloadUrl?: string;
  docId?: string;
  attachmentId?: string;
  localFilePath?: string;
  sizeBytes?: number;
  autoOpenQuickLook?: boolean;
  /** pdf doc.content (annotation JSON v1): shown read-only on the in-app PDF reader */
  annotationsJson?: string | null;
}

function fmtBytes(bytes?: number): string {
  if (!bytes || !Number.isFinite(bytes) || bytes <= 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

/** "Download" action: bytes via the no-redirect credential gate, saved from a blob: URL (never a token href). */
function DownloadAction({
  url,
  apiBase,
  fileName,
  className,
  style,
  children,
}: {
  url: string;
  apiBase: string;
  fileName: string;
  className?: string;
  style: React.CSSProperties;
  children: React.ReactNode;
}) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const run = async () => {
    if (busy) return;
    setBusy(true);
    setFailed(false);
    try {
      await downloadTrustedFile(url, { apiBase, fileName });
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <button
      type="button"
      disabled={busy}
      aria-busy={busy}
      onClick={() => void run()}
      className={className}
      style={{ ...style, cursor: "pointer", opacity: busy ? 0.65 : 1 }}
    >
      {busy ? <Loader2 size={13} className="animate-spin" /> : null}
      {failed ? <span>下载失败，点按重试</span> : children}
    </button>
  );
}

export function MobileRichFileBody({
  apiBase,
  fileName,
  mimeType = "",
  kindHint,
  rawUrl,
  downloadUrl,
  docId,
  attachmentId,
  localFilePath,
  sizeBytes,
  autoOpenQuickLook = true,
  annotationsJson,
}: MobileRichFileBodyProps) {
  const previewKind: UnifiedFilePreviewKind = classifyUnifiedPreviewKind(
    fileName,
    mimeType,
    kindHint,
  );
  const nativeQuickLookAvailable = hasNativeQuickLookBridge();
  const quickLookPreferred = isQuickLookPreferredFile(fileName, mimeType);
  const officeHtmlSupported = isOfficeHtmlPreviewable(fileName, mimeType);
  // PDFs open in the in-app pdf.js reader (Track 7) on Web AND iOS; QuickLook is only the "open with" fallback.
  const inAppPdf = previewKind === "pdf" && Boolean(rawUrl);

  // Element previews never see the pair token: trusted API bytes arrive as a blob: URL (no-redirect Bearer fetch).
  const mediaEnabled =
    previewKind === "image" ||
    previewKind === "video" ||
    previewKind === "audio" ||
    // a PDF with a rawUrl is fetched once, by the pdf.js reader itself (no extra blob fetch)
    (previewKind === "pdf" && !inAppPdf && !(nativeQuickLookAvailable && quickLookPreferred) && !officeHtmlSupported);
  const media = useTrustedFileSrc(rawUrl, apiBase, mediaEnabled);
  const saveUrl = downloadUrl || rawUrl;

  const [zoomed, setZoomed] = useState(false);
  const [qlStatus, setQlStatus] = useState<"idle" | "opening" | "opened" | "error">("idle");
  const [qlError, setQlError] = useState<string | null>(null);
  const [officeHtml, setOfficeHtml] = useState<string | null>(null);
  const [officeLoading, setOfficeLoading] = useState(false);
  const [officeError, setOfficeError] = useState<string | null>(null);
  const autoOpenedUrlRef = useRef<string | null>(null);

  // one in-flight QuickLook preflight at a time; aborted on exit (unmount) or when the file changes
  const qlAbortRef = useRef<AbortController | null>(null);
  useEffect(
    () => () => {
      if (qlAbortRef.current) {
        qlAbortRef.current.abort();
        qlAbortRef.current = null;
        // the auto-open never reached the bridge: let it be re-issued (React StrictMode re-runs effects after
        // this cleanup on the same file; a real file switch / unmount is unaffected)
        autoOpenedUrlRef.current = null;
      }
    },
    [rawUrl],
  );

  const triggerNativeQuickLook = useCallback(() => {
    if (!rawUrl || !nativeQuickLookAvailable) return false;
    qlAbortRef.current?.abort();
    const ctl = new AbortController();
    qlAbortRef.current = ctl;
    setQlStatus("opening");
    setQlError(null);
    // token-free URL + authToken only for the paired server's file routes, after a redirect:"error" pre-check;
    // anything else (external, other port, redirecting) is refused before the bridge call. A preflight that
    // completes after the preview was closed or switched is dropped (signal re-checked before posting).
    void openNativeQuickLookChecked({
      url: rawUrl,
      filename: fileName,
      mimeType,
      apiBase,
      signal: ctl.signal,
    }).then((result) => {
      if (ctl.signal.aborted) return;
      if (qlAbortRef.current === ctl) qlAbortRef.current = null;
      if (!result.ok) {
        setQlStatus("error");
        setQlError(result.error || "无法调用系统 QuickLook 预览");
      }
    });
    return true;
  }, [rawUrl, apiBase, nativeQuickLookAvailable, fileName, mimeType]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const onPreviewResult = (e: Event) => {
      const detail = (e as CustomEvent<{ ok?: boolean; error?: string }>).detail;
      if (!detail) return;
      if (detail.ok) {
        setQlStatus("opened");
        setQlError(null);
      } else {
        setQlStatus("error");
        setQlError(detail.error || "原生预览加载失败");
      }
    };
    window.addEventListener("3pace:native-preview-result", onPreviewResult);
    return () => window.removeEventListener("3pace:native-preview-result", onPreviewResult);
  }, []);

  useEffect(() => {
    if (
      autoOpenQuickLook &&
      !inAppPdf &&
      nativeQuickLookAvailable &&
      quickLookPreferred &&
      rawUrl &&
      autoOpenedUrlRef.current !== rawUrl
    ) {
      autoOpenedUrlRef.current = rawUrl;
      triggerNativeQuickLook();
    }
  }, [autoOpenQuickLook, inAppPdf, nativeQuickLookAvailable, quickLookPreferred, rawUrl, triggerNativeQuickLook]);

  // Load Office HTML fallback for .docx/.pptx (used on web/desktop or if QuickLook unavailable/errored)
  useEffect(() => {
    if (!officeHtmlSupported || (!docId && !attachmentId)) return;
    if (nativeQuickLookAvailable && qlStatus !== "error") return;
    let cancelled = false;
    setOfficeLoading(true);
    setOfficeError(null);
    const query = new URLSearchParams();
    if (docId) query.set("docId", docId);
    if (attachmentId) query.set("attachmentId", attachmentId);
    const base = apiBase.replace(/\/+$/, "");
    void trustedFileFetch(`${base}/api/files/preview-html?${query.toString()}`, { apiBase })
      .then(async (res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return (await res.json()) as { ok?: boolean; html?: string; error?: string };
      })
      .then((data) => {
        if (cancelled) return;
        if (data.ok !== false && typeof data.html === "string" && data.html.trim()) {
          setOfficeHtml(data.html);
        } else {
          setOfficeError(data.error || "暂不支持在线预览该文档");
        }
      })
      .catch(() => {
        if (!cancelled) setOfficeError("文档预览加载失败");
      })
      .finally(() => {
        if (!cancelled) setOfficeLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [officeHtmlSupported, docId, attachmentId, apiBase, nativeQuickLookAvailable, qlStatus]);

  if (mediaEnabled && rawUrl && !media.src) {
    return (
      <div
        data-mobile-media-pending
        style={{ flex: 1, minHeight: 220, padding: 24, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 12, textAlign: "center", color: "var(--m-ink-3)", fontSize: 13 }}
      >
        {media.error ? (
          <>
            <FileText size={26} strokeWidth={1.5} />
            <div>{media.error}</div>
            <DownloadAction
              url={saveUrl}
              apiBase={apiBase}
              fileName={fileName}
              className="tp-tap"
              style={{ height: 36, padding: "0 16px", borderRadius: 999, border: "0.5px solid var(--m-border)", background: "var(--m-surface)", color: "var(--m-ink)", fontSize: 13, fontWeight: 500, gap: 6 }}
            >
              <Download size={13.5} />
              <span>下载原文件</span>
            </DownloadAction>
          </>
        ) : (
          <>
            <Loader2 size={16} className="animate-spin" />
            <span>正在加载预览…</span>
          </>
        )}
      </div>
    );
  }

  // 1. Image Preview (Full-screen zoomable <img>)
  if (previewKind === "image" && rawUrl) {
    return (
      <div
        style={{
          flex: 1,
          minHeight: 0,
          display: "flex",
          flexDirection: "column",
          position: "relative",
          background: "var(--m-cool-canvas, var(--m-canvas))",
          overflow: zoomed ? "auto" : "hidden",
          WebkitOverflowScrolling: "touch",
        }}
      >
        <div
          onClick={() => setZoomed((z) => !z)}
          style={{
            flex: 1,
            display: "flex",
            alignItems: zoomed ? "flex-start" : "center",
            justifyContent: zoomed ? "flex-start" : "center",
            padding: zoomed ? 0 : 12,
            minHeight: "100%",
            cursor: zoomed ? "zoom-out" : "zoom-in",
          }}
        >
          <img
            src={media.src}
            alt={fileName}
            style={
              zoomed
                ? {
                    width: "185%",
                    maxWidth: "none",
                    height: "auto",
                    display: "block",
                  }
                : {
                    maxWidth: "100%",
                    maxHeight: "78vh",
                    borderRadius: 10,
                    border: "0.5px solid var(--m-border)",
                    objectFit: "contain",
                    display: "block",
                  }
            }
          />
        </div>
        <button
          type="button"
          onClick={() => setZoomed((z) => !z)}
          aria-label={zoomed ? "缩小图片" : "放大图片"}
          className="tp-tap"
          style={{
            position: "absolute",
            right: 14,
            bottom: 14,
            height: 32,
            minHeight: 32,
            padding: "0 11px",
            borderRadius: 999,
            border: "0.5px solid var(--m-border)",
            background: "var(--m-surface)",
            color: "var(--m-ink)",
            fontSize: 12,
            fontWeight: 600,
            gap: 5,
            boxShadow: "0 4px 14px rgba(0,0,0,0.12)",
          }}
        >
          {zoomed ? <ZoomOut size={13} /> : <ZoomIn size={13} />}
          <span>{zoomed ? "还原" : "放大"}</span>
        </button>
      </div>
    );
  }

  // 2. Video Preview
  if (previewKind === "video" && rawUrl) {
    return (
      <div
        style={{
          flex: 1,
          minHeight: 0,
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          padding: 12,
          background: "#0B0C0E",
        }}
      >
        <video
          src={media.src}
          controls
          playsInline
          preload="metadata"
          style={{
            width: "100%",
            maxWidth: "100%",
            maxHeight: "76vh",
            borderRadius: 12,
            background: "#000000",
            outline: "none",
            display: "block",
          }}
        />
      </div>
    );
  }

  // 3. Audio Preview
  if (previewKind === "audio" && rawUrl) {
    return (
      <div
        style={{
          flex: 1,
          minHeight: 0,
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          justifyContent: "center",
          gap: 16,
          padding: 24,
          background: "var(--m-cool-canvas, var(--m-canvas))",
        }}
      >
        <span
          style={{
            width: 64,
            height: 64,
            borderRadius: 18,
            border: "0.5px solid var(--m-border)",
            background: "var(--m-surface)",
            color: "var(--m-ink)",
            display: "inline-flex",
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          <Music2 size={28} strokeWidth={1.6} />
        </span>
        <div style={{ textAlign: "center" }}>
          <div style={{ fontSize: 15, fontWeight: 600, color: "var(--m-ink)" }}>{fileName}</div>
          {sizeBytes ? (
            <div style={{ fontSize: 12, color: "var(--m-ink-3)", marginTop: 4 }}>{fmtBytes(sizeBytes)}</div>
          ) : null}
        </div>
        <audio
          src={media.src}
          controls
          preload="metadata"
          style={{ width: "100%", maxWidth: 360 }}
        />
      </div>
    );
  }

  // 4. Archive (ZIP / TAR) Preview
  if (previewKind === "archive") {
    return (
      <div
        className="tp-scroll-y"
        style={{
          flex: 1,
          minHeight: 0,
          padding: 16,
          background: "var(--m-cool-canvas, var(--m-canvas))",
        }}
      >
        <div
          style={{
            borderRadius: 14,
            border: "0.5px solid var(--m-border)",
            background: "var(--m-surface)",
            overflow: "hidden",
          }}
        >
          <div
            className="tp-hairline-b"
            style={{
              padding: "11px 14px",
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 8,
            }}
          >
            <div style={{ display: "inline-flex", alignItems: "center", gap: 7, fontSize: 13, fontWeight: 600 }}>
              <Archive size={15} style={{ color: "var(--m-ink-2)" }} />
              <span>压缩包内容</span>
            </div>
          </div>
          {/* same raw-file reader + ZIP / TAR parser as MobileFilePreviewSheet (no /api/archives/list route exists) */}
          <MobileArchivePreview url={rawUrl} apiBase={apiBase} fileName={fileName} sizeBytes={sizeBytes} />
        </div>
      </div>
    );
  }

  // 5. PDF: in-app pdf.js reader (virtual pages, page capsule, pinch zoom, read-only annotations)
  if (inAppPdf) {
    const openWith = () => {
      if (nativeQuickLookAvailable && triggerNativeQuickLook()) return;
      window.open(downloadUrl || rawUrl, "_blank", "noopener,noreferrer");
    };
    return (
      <div data-mobile-pdf-entry="" style={{ flex: 1, minHeight: "74vh", height: "var(--tp-viewport-height, 100dvh)", display: "flex", flexDirection: "column" }}>
        {/* a historically credentialed URL never reaches the reader: the token travels only as Bearer (Track 9) */}
        <MobilePdfViewer src={publicFileUrl(rawUrl!, apiBase)} title={fileName} annotationsJson={annotationsJson} apiBase={apiBase} onShare={openWith} />
      </div>
    );
  }

  // 5b. iOS Native QuickLook Launch Card for PDF / Office / Pages / Keynote / RTF
  if (nativeQuickLookAvailable && quickLookPreferred && rawUrl) {
    return (
      <div
        style={{
          flex: 1,
          minHeight: 0,
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          justifyContent: "center",
          gap: 14,
          padding: 24,
          textAlign: "center",
          background: "var(--m-cool-canvas, var(--m-canvas))",
        }}
      >
        <span
          style={{
            width: 56,
            height: 56,
            borderRadius: 16,
            border: "0.5px solid var(--m-border)",
            background: "var(--m-surface)",
            color: "var(--m-ink)",
            display: "inline-flex",
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          <FileText size={26} strokeWidth={1.65} />
        </span>
        <div style={{ maxWidth: 280 }}>
          <div style={{ fontSize: 15, fontWeight: 650, color: "var(--m-ink)", wordBreak: "break-word" }}>
            {fileName}
          </div>
          <div style={{ fontSize: 12.5, color: "var(--m-ink-3)", marginTop: 5, lineHeight: 1.5 }}>
            {qlStatus === "opening"
              ? "正在调用 iOS 原生 QuickLook 加载文档…"
              : qlStatus === "error"
                ? qlError || "原生预览失败，可重试或下载原文件"
                : "支持多页流畅缩放、文本选取与系统分享"}
          </div>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", justifyContent: "center" }}>
          <button
            type="button"
            disabled={qlStatus === "opening"}
            onClick={() => triggerNativeQuickLook()}
            className="tp-tap"
            style={{
              height: 38,
              minHeight: 38,
              padding: "0 18px",
              borderRadius: 999,
              border: "none",
              background: "var(--m-capsule-bg)",
              color: "var(--m-capsule-ink)",
              fontSize: 13,
              fontWeight: 600,
              gap: 6,
              opacity: qlStatus === "opening" ? 0.65 : 1,
            }}
          >
            {qlStatus === "opening" ? <Loader2 size={14} className="animate-spin" /> : <Eye size={14} />}
            <span>{qlStatus === "opening" ? "加载中…" : "原生 QuickLook 预览"}</span>
          </button>
          {saveUrl && (
            <DownloadAction
              url={saveUrl}
              apiBase={apiBase}
              fileName={fileName}
              className="tp-tap"
              style={{
                height: 38,
                minHeight: 38,
                padding: "0 15px",
                borderRadius: 999,
                border: "0.5px solid var(--m-border)",
                background: "var(--m-surface)",
                color: "var(--m-ink)",
                fontSize: 13,
                fontWeight: 550,
                gap: 5,
              }}
            >
              <Download size={13.5} />
              <span>下载原文件</span>
            </DownloadAction>
          )}
        </div>
      </div>
    );
  }

  // 6. Web / Desktop fallback for .docx / .pptx via /api/files/preview-html
  if (officeHtmlSupported) {
    if (officeLoading) {
      return (
        <div style={{ flex: 1, display: "flex", alignItems: "center", justifyContent: "center", gap: 8, color: "var(--m-ink-3)", fontSize: 13 }}>
          <Loader2 size={15} className="animate-spin" />
          <span>正在渲染文档预览…</span>
        </div>
      );
    }
    if (officeHtml) {
      return (
        <iframe
          srcDoc={officeHtml}
          title={fileName}
          sandbox=""
          referrerPolicy="no-referrer"
          style={{
            flex: 1,
            width: "100%",
            minHeight: "74vh",
            border: "none",
            background: "#FFFFFF",
            display: "block",
          }}
        />
      );
    }
    if (officeError) {
      return (
        <div style={{ flex: 1, padding: 28, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 12, textAlign: "center", color: "var(--m-ink-3)", fontSize: 13 }}>
          <FileText size={28} strokeWidth={1.5} />
          <div>{officeError}</div>
          {saveUrl && (
            <DownloadAction
              url={saveUrl}
              apiBase={apiBase}
              fileName={fileName}
              className="tp-tap"
              style={{
                height: 36,
                padding: "0 16px",
                borderRadius: 999,
                border: "0.5px solid var(--m-border)",
                background: "var(--m-surface)",
                color: "var(--m-ink)",
                fontSize: 13,
                fontWeight: 500,
                gap: 6,
              }}
            >
              <Download size={13.5} />
              <span>下载原文件</span>
            </DownloadAction>
          )}
        </div>
      );
    }
  }

  // 8. Generic binary fallback
  return (
    <div
      style={{
        flex: 1,
        padding: 28,
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        justifyContent: "center",
        gap: 12,
        textAlign: "center",
      }}
    >
      <span
        style={{
          width: 52,
          height: 52,
          borderRadius: 14,
          background: "var(--m-subtle)",
          display: "inline-flex",
          alignItems: "center",
          justifyContent: "center",
          color: "var(--m-ink-2)",
        }}
      >
        <FileText size={22} />
      </span>
      <div style={{ fontSize: 14.5, fontWeight: 500, color: "var(--m-ink)" }}>{fileName}</div>
      <div style={{ fontSize: 12.5, color: "var(--m-ink-3)", maxWidth: 260, lineHeight: 1.5 }}>
        暂不支持内嵌预览此文件格式，你可以转发或下载原文件。
      </div>
      {saveUrl && (
        <DownloadAction
          url={saveUrl}
          apiBase={apiBase}
          fileName={fileName}
          className="tp-tap"
          style={{
            marginTop: 4,
            height: 36,
            padding: "0 16px",
            borderRadius: 999,
            border: "0.5px solid var(--m-border)",
            background: "var(--m-surface)",
            color: "var(--m-ink)",
            fontSize: 13,
            fontWeight: 500,
            gap: 6,
          }}
        >
          <Download size={13.5} />
          <span>下载原文件</span>
        </DownloadAction>
      )}
    </div>
  );
}
