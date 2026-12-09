import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  Archive,
  Download,
  ExternalLink,
  Eye,
  FileText,
  Folder,
  Loader2,
  Music2,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { getAuthHeaders } from "../api.ts";
import {
  classifyUnifiedPreviewKind,
  hasNativeQuickLookBridge,
  isOfficeHtmlPreviewable,
  isQuickLookPreferredFile,
  openNativeQuickLook,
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
}

function fmtBytes(bytes?: number): string {
  if (!bytes || !Number.isFinite(bytes) || bytes <= 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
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
}: MobileRichFileBodyProps) {
  const previewKind: UnifiedFilePreviewKind = classifyUnifiedPreviewKind(
    fileName,
    mimeType,
    kindHint,
  );
  const nativeQuickLookAvailable = hasNativeQuickLookBridge();
  const quickLookPreferred = isQuickLookPreferredFile(fileName, mimeType);
  const officeHtmlSupported = isOfficeHtmlPreviewable(fileName, mimeType);

  const [zoomed, setZoomed] = useState(false);
  const [qlStatus, setQlStatus] = useState<"idle" | "opening" | "opened" | "error">("idle");
  const [qlError, setQlError] = useState<string | null>(null);
  const [officeHtml, setOfficeHtml] = useState<string | null>(null);
  const [officeLoading, setOfficeLoading] = useState(false);
  const [officeError, setOfficeError] = useState<string | null>(null);
  const [archiveEntries, setArchiveEntries] = useState<ArchiveEntryItem[] | null>(null);
  const [archiveLoading, setArchiveLoading] = useState(false);
  const [archiveError, setArchiveError] = useState<string | null>(null);
  const autoOpenedUrlRef = useRef<string | null>(null);

  const triggerNativeQuickLook = useCallback(() => {
    if (!rawUrl || !nativeQuickLookAvailable) return false;
    setQlStatus("opening");
    setQlError(null);
    const invoked = openNativeQuickLook({
      url: rawUrl,
      filename: fileName,
      mimeType,
    });
    if (!invoked) {
      setQlStatus("error");
      setQlError("无法调用系统 QuickLook 预览");
    }
    return invoked;
  }, [rawUrl, nativeQuickLookAvailable, fileName, mimeType]);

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
      nativeQuickLookAvailable &&
      quickLookPreferred &&
      rawUrl &&
      autoOpenedUrlRef.current !== rawUrl
    ) {
      autoOpenedUrlRef.current = rawUrl;
      triggerNativeQuickLook();
    }
  }, [autoOpenQuickLook, nativeQuickLookAvailable, quickLookPreferred, rawUrl, triggerNativeQuickLook]);

  // Load archive file listing via /api/archives/list
  useEffect(() => {
    if (previewKind !== "archive") return;
    let cancelled = false;
    setArchiveLoading(true);
    setArchiveError(null);
    const query = new URLSearchParams();
    if (docId) query.set("docId", docId);
    if (attachmentId) query.set("attachmentId", attachmentId);
    if (localFilePath) query.set("path", localFilePath);
    const base = apiBase.replace(/\/+$/, "");
    void fetch(`${base}/api/archives/list?${query.toString()}`, {
      headers: { ...getAuthHeaders() },
    })
      .then(async (res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return (await res.json()) as {
          ok?: boolean;
          entries?: Array<Record<string, unknown>>;
          files?: Array<Record<string, unknown>>;
          error?: string;
        };
      })
      .then((data) => {
        if (cancelled) return;
        const rawList = Array.isArray(data.entries)
          ? data.entries
          : Array.isArray(data.files)
            ? data.files
            : [];
        const normalized: ArchiveEntryItem[] = rawList.map((item) => {
          const p = String(item.path ?? item.name ?? "");
          const n = String(item.name ?? (p.split("/").filter(Boolean).pop() || p));
          return {
            name: n || "(未命名)",
            path: p || n,
            size: typeof item.size === "number" ? item.size : typeof item.sizeBytes === "number" ? item.sizeBytes : undefined,
            isDir: Boolean(item.isDir ?? item.isDirectory ?? p.endsWith("/")),
          };
        });
        setArchiveEntries(normalized);
      })
      .catch(() => {
        if (!cancelled) setArchiveError("无法读取压缩包目录");
      })
      .finally(() => {
        if (!cancelled) setArchiveLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [previewKind, docId, attachmentId, localFilePath, apiBase]);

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
    void fetch(`${base}/api/files/preview-html?${query.toString()}`, {
      headers: { ...getAuthHeaders() },
    })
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
            src={rawUrl}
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
          src={rawUrl}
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
          src={rawUrl}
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
            {archiveEntries && (
              <span className="tp-tabular" style={{ fontSize: 11.5, color: "var(--m-ink-3)" }}>
                {archiveEntries.length} 项
              </span>
            )}
          </div>
          {archiveLoading ? (
            <div style={{ padding: 28, display: "flex", alignItems: "center", justifyContent: "center", gap: 8, color: "var(--m-ink-3)", fontSize: 13 }}>
              <Loader2 size={15} className="animate-spin" />
              <span>正在解析压缩包…</span>
            </div>
          ) : archiveError ? (
            <div style={{ padding: 24, textAlign: "center", color: "var(--m-ink-3)", fontSize: 13 }}>
              {archiveError}
            </div>
          ) : archiveEntries && archiveEntries.length > 0 ? (
            <div>
              {archiveEntries.map((entry, idx) => (
                <div
                  key={`${entry.path ?? entry.name}-${idx}`}
                  className={idx < archiveEntries.length - 1 ? "tp-hairline-b" : undefined}
                  style={{
                    padding: "9px 14px",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 10,
                  }}
                >
                  <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0, flex: 1 }}>
                    {entry.isDir ? (
                      <Folder size={14} style={{ color: "var(--m-ink-3)", flexShrink: 0 }} />
                    ) : (
                      <FileText size={14} style={{ color: "var(--m-ink-3)", flexShrink: 0 }} />
                    )}
                    <span
                      style={{
                        fontSize: 12.5,
                        fontFamily: "var(--font-mono)",
                        color: "var(--m-ink)",
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        whiteSpace: "nowrap",
                      }}
                    >
                      {entry.path || entry.name}
                    </span>
                  </div>
                  {entry.size ? (
                    <span className="tp-tabular" style={{ fontSize: 11, color: "var(--m-ink-3)", flexShrink: 0 }}>
                      {fmtBytes(entry.size)}
                    </span>
                  ) : null}
                </div>
              ))}
            </div>
          ) : (
            <div style={{ padding: 24, textAlign: "center", color: "var(--m-ink-3)", fontSize: 13 }}>
              压缩包内暂无文件条目
            </div>
          )}
        </div>
      </div>
    );
  }

  // 5. iOS Native QuickLook Launch Card for PDF / Office / Pages / Keynote / RTF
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
          {(downloadUrl || rawUrl) && (
            <a
              href={downloadUrl || rawUrl}
              download={fileName}
              target="_blank"
              rel="noopener noreferrer"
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
                textDecoration: "none",
                gap: 5,
              }}
            >
              <Download size={13.5} />
              <span>下载原文件</span>
            </a>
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
          sandbox="allow-same-origin"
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
          {(downloadUrl || rawUrl) && (
            <a
              href={downloadUrl || rawUrl}
              download={fileName}
              target="_blank"
              rel="noopener noreferrer"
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
                textDecoration: "none",
                gap: 6,
              }}
            >
              <Download size={13.5} />
              <span>下载原文件</span>
            </a>
          )}
        </div>
      );
    }
  }

  // 7. Web PDF fallback
  if (previewKind === "pdf" && rawUrl) {
    return (
      <div style={{ flex: 1, minHeight: 420, display: "flex", flexDirection: "column" }}>
        <iframe
          src={rawUrl}
          title={fileName}
          style={{
            flex: 1,
            width: "100%",
            minHeight: "74vh",
            border: "none",
            background: "#FFFFFF",
            display: "block",
          }}
        />
        <div
          className="tp-hairline-t"
          style={{
            padding: "10px 16px",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            background: "var(--m-surface)",
          }}
        >
          <span style={{ fontSize: 12, color: "var(--m-ink-3)" }}>如 PDF 未完整渲染，可在系统浏览器打开</span>
          <a
            href={downloadUrl || rawUrl}
            download={fileName}
            target="_blank"
            rel="noopener noreferrer"
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 4,
              fontSize: 12,
              fontWeight: 500,
              color: "var(--m-ink)",
              textDecoration: "none",
            }}
          >
            <span>下载原文件</span>
            <ExternalLink size={12} />
          </a>
        </div>
      </div>
    );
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
      {(downloadUrl || rawUrl) && (
        <a
          href={downloadUrl || rawUrl}
          download={fileName}
          target="_blank"
          rel="noopener noreferrer"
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
            textDecoration: "none",
            gap: 6,
          }}
        >
          <Download size={13.5} />
          <span>下载原文件</span>
        </a>
      )}
    </div>
  );
}
