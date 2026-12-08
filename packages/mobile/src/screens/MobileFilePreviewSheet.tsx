import React, { useEffect, useMemo, useRef, useState } from "react";
import type { ArtifactItem, ChatAttachment } from "@3pace/shared";
import {
  ArrowLeft,
  Check,
  Copy,
  Download,
  ExternalLink,
  FileCode2,
  FileText,
  Forward,
  Loader2,
  Share2,
} from "lucide-react";
import {
  getAuthHeaders,
  type ArtifactPreviewMeta,
  type MobileApiClient,
} from "../api.ts";
import { SwipeBackScreen } from "../components/SwipeBackScreen.tsx";
import { buildMobileDownloadUrl, resolveMobileFileUrl, shareExternally } from "../lib/nativeShare.ts";
import { copyMobileFilesToClipboard } from "../lib/mobileClipboard.ts";

export interface MobileFilePreviewTarget {
  attachment?: ChatAttachment;
  artifact?: ArtifactItem;
  resolvedUrl?: string;
  localFilePath?: string;
  title?: string;
}

export interface MobileFilePreviewSheetProps {
  target: MobileFilePreviewTarget | null;
  api: MobileApiClient;
  onForward: (target: MobileFilePreviewTarget) => void;
  onClose: () => void;
}

const IMAGE_EXT_RE = /\.(png|jpe?g|gif|webp|svg|bmp|ico|avif)$/i;
const VIDEO_EXT_RE = /\.(mp4|mov|webm|m4v|ogv)$/i;
const PDF_EXT_RE = /\.pdf$/i;
const TEXT_EXT_RE =
  /\.(md|markdown|txt|json|csv|tsv|xml|html?|css|scss|js|jsx|mjs|cjs|ts|tsx|py|rs|go|java|c|cpp|h|hpp|sh|zsh|bash|yaml|yml|toml|sql|log|ini|env)$/i;

function formatBytes(bytes?: number): string {
  if (!bytes || !Number.isFinite(bytes) || bytes <= 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function classifyPreview(
  name: string,
  mimeType: string,
  kindHint?: string,
): "image" | "video" | "pdf" | "text" | "binary" {
  const m = (mimeType || "").toLowerCase();
  if (kindHint === "image" || m.startsWith("image/") || IMAGE_EXT_RE.test(name)) return "image";
  if (m.startsWith("video/") || VIDEO_EXT_RE.test(name)) return "video";
  if (m === "application/pdf" || PDF_EXT_RE.test(name)) return "pdf";
  if (
    m.startsWith("text/") ||
    m.includes("json") ||
    m.includes("xml") ||
    m.includes("yaml") ||
    m.includes("javascript") ||
    TEXT_EXT_RE.test(name)
  ) {
    return "text";
  }
  return "binary";
}

export function MobileFilePreviewSheet({
  target,
  api,
  onForward,
  onClose,
}: MobileFilePreviewSheetProps) {
  const [meta, setMeta] = useState<ArtifactPreviewMeta | null>(null);
  const [textBody, setTextBody] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [copying, setCopying] = useState(false);
  const [sharing, setSharing] = useState(false);
  const [shareToast, setShareToast] = useState<string | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  const showShareToast = (msg: string) => {
    setShareToast(msg);
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setShareToast(null), 2200);
  };

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    };
  }, []);

  const fileName =
    target?.attachment?.name ||
    target?.artifact?.title ||
    target?.title ||
    (target?.localFilePath ? target.localFilePath.split("/").pop() || "本地文件" : "文件预览");
  const initialMime = target?.attachment?.mimeType || "";
  const lookupId = target?.artifact?.id || target?.attachment?.id || "";

  const effectiveMime = meta?.mimeType || initialMime;
  const effectiveSize = meta?.sizeBytes ?? target?.attachment?.sizeBytes;
  const rawCandidate = useMemo(() => {
    if (meta?.rawUrl) return meta.rawUrl;
    if (target?.resolvedUrl) return target.resolvedUrl;
    if (target?.attachment?.url) return target.attachment.url;
    if (target?.localFilePath) return `/api/files/raw?path=${encodeURIComponent(target.localFilePath)}`;
    if (target?.attachment?.id) return `/api/files/raw?attachmentId=${encodeURIComponent(target.attachment.id)}`;
    return "";
  }, [meta?.rawUrl, target?.resolvedUrl, target?.attachment?.url, target?.attachment?.id, target?.localFilePath]);
  const rawUrl = useMemo(() => resolveMobileFileUrl(rawCandidate, api.baseUrl), [rawCandidate, api.baseUrl]);
  const downloadUrl = useMemo(() => buildMobileDownloadUrl(rawCandidate, api.baseUrl), [rawCandidate, api.baseUrl]);

  const previewKind = useMemo(() => {
    if (target?.localFilePath && !target.attachment && !target.artifact) {
      const classified = classifyPreview(fileName, effectiveMime);
      return classified === "binary" ? "text" : classified;
    }
    return classifyPreview(fileName, effectiveMime, target?.attachment?.kind);
  }, [fileName, effectiveMime, target?.attachment?.kind, target?.localFilePath, target?.attachment, target?.artifact]);

  useEffect(() => {
    if (!target) return;
    let cancelled = false;
    setMeta(null);
    setTextBody(null);
    setError(null);

    const run = async () => {
      setLoading(true);
      try {
        // 0. Local file path (from intercepted Markdown links)
        if (target.localFilePath && !lookupId) {
          const localKind = classifyPreview(fileName, initialMime, target.attachment?.kind);
          if (localKind === "image" || localKind === "video" || localKind === "pdf") {
            setMeta({
              ok: true,
              title: fileName,
              filePath: target.localFilePath,
              rawUrl: `/api/files/raw?path=${encodeURIComponent(target.localFilePath)}`,
            });
            setLoading(false);
            return;
          }
          const content = await api.fetchLocalFileContent(target.localFilePath);
          if (cancelled) return;
          if (typeof content === "string") {
            setMeta({
              ok: true,
              title: fileName,
              filePath: target.localFilePath,
              textContent: content,
            });
            setTextBody(content);
            setLoading(false);
            return;
          }
          setError("无法读取该本地文件（可能不在已挂载工作区目录中）");
          setLoading(false);
          return;
        }

        // 1. Try /api/artifacts/:id/content for artifacts and attachments (server resolves both)
        if (lookupId) {
          const fetched = await api.fetchArtifactContent(lookupId);
          if (cancelled) return;
          if (fetched && fetched.ok) {
            setMeta(fetched);
            if (typeof fetched.textContent === "string") {
              setTextBody(fetched.textContent);
              setLoading(false);
              return;
            }
          }
        }

        // 2. If text-like and not loaded yet, fetch directly from attachment raw URL
        const kind = classifyPreview(fileName, initialMime, target.attachment?.kind);
        if (kind === "text") {
          if (target.attachment?.textPreview && !rawUrl) {
            setTextBody(target.attachment.textPreview);
          } else {
            const directUrl = resolveMobileFileUrl(target.resolvedUrl || target.attachment?.url, api.baseUrl);
            if (directUrl) {
              const res = await fetch(directUrl, { headers: { ...getAuthHeaders() } });
              if (!cancelled && res.ok) {
                const txt = await res.text();
                setTextBody(txt);
              }
            }
          }
        }
      } catch {
        if (!cancelled) {
          setError("文件预览加载失败");
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    };

    void run();
    return () => {
      cancelled = true;
    };
  }, [target, lookupId, api, fileName, initialMime, rawUrl]);

  const isJson = /\.json$/i.test(fileName) || effectiveMime.toLowerCase().includes("json");
  const formattedText = useMemo(() => {
    if (textBody === null) return null;
    if (isJson) {
      try {
        return JSON.stringify(JSON.parse(textBody), null, 2);
      } catch {
        return textBody;
      }
    }
    return textBody;
  }, [textBody, isJson]);

  if (!target) return null;

  const handleCopyFile = async () => {
    if (copying) return;
    setCopying(true);
    try {
      const res = await copyMobileFilesToClipboard(
        [
          {
            url: rawCandidate || "",
            mimeType: effectiveMime || undefined,
            fileName,
            fallbackText: formattedText ?? rawUrl ?? fileName,
          },
        ],
        { apiBase: api.baseUrl },
      );
      if (res.ok) {
        setCopied(true);
        showShareToast("已复制");
        window.setTimeout(() => setCopied(false), 2000);
      } else if (res.error) {
        showShareToast(res.error);
      }
    } finally {
      setCopying(false);
    }
  };

  const handleExternalShare = async () => {
    if (sharing) return;
    setSharing(true);
    try {
      const res = await shareExternally({
        title: fileName,
        fileName,
        mimeType: effectiveMime || undefined,
        fileUrl: rawCandidate || undefined,
        text: !rawCandidate && formattedText ? formattedText : undefined,
        apiBase: api.baseUrl,
      });
      if (!res.cancelled && res.message) {
        showShareToast(res.message);
      }
    } finally {
      setSharing(false);
    }
  };

  return (
    <SwipeBackScreen onBack={onClose}>
      <div
        style={{
          flex: 1,
          minHeight: 0,
          display: "flex",
          flexDirection: "column",
          background: "var(--m-canvas)",
          color: "var(--m-ink)",
        }}
      >
        {/* Top Bar */}
        <header
          className="tp-safe-top tp-hairline-b"
          style={{ background: "var(--m-surface)", flexShrink: 0 }}
        >
          <div
            style={{
              height: 50,
              padding: "0 10px 0 8px",
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 8,
            }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0, flex: 1 }}>
              <button
                type="button"
                onClick={onClose}
                aria-label="关闭预览"
                className="tp-tap"
                style={{
                  width: 34,
                  minWidth: 34,
                  height: 34,
                  minHeight: 34,
                  borderRadius: 999,
                  border: "none",
                  background: "transparent",
                  color: "var(--m-ink)",
                  flexShrink: 0,
                }}
              >
                <ArrowLeft size={19} strokeWidth={2} />
              </button>
              <div style={{ minWidth: 0, flex: 1 }}>
                <div
                  style={{
                    fontSize: 14.5,
                    fontWeight: 500,
                    color: "var(--m-ink)",
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                    whiteSpace: "nowrap",
                  }}
                >
                  {fileName}
                </div>
                <div
                  className="tp-tabular"
                  style={{
                    fontSize: 11,
                    color: "var(--m-ink-3)",
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                    whiteSpace: "nowrap",
                  }}
                >
                  {[effectiveMime.split(";")[0], formatBytes(effectiveSize)].filter(Boolean).join(" · ") || "文件"}
                </div>
              </div>
            </div>

            <div style={{ display: "inline-flex", alignItems: "center", gap: 6, flexShrink: 0 }}>
              <button
                type="button"
                disabled={copying}
                onClick={() => void handleCopyFile()}
                aria-label="复制文件"
                className="tp-tap"
                style={{
                  height: 30,
                  minHeight: 30,
                  padding: "0 12px",
                  borderRadius: 999,
                  border: "none",
                  background: copied ? "rgba(16, 185, 129, 0.92)" : "var(--m-capsule-bg)",
                  color: copied ? "#FFFFFF" : "var(--m-capsule-ink)",
                  fontSize: 12,
                  fontWeight: 550,
                  gap: 4,
                  opacity: copying ? 0.65 : 1,
                }}
              >
                {copying ? (
                  <Loader2 size={12.5} className="animate-spin" />
                ) : copied ? (
                  <Check size={12.5} strokeWidth={2.3} />
                ) : (
                  <Copy size={12.5} />
                )}
                <span>{copied ? "已复制" : "复制"}</span>
              </button>

              <button
                type="button"
                onClick={() => onForward(target)}
                aria-label="转发"
                className="tp-tap"
                style={{
                  height: 30,
                  minHeight: 30,
                  padding: "0 10px",
                  borderRadius: 999,
                  border: "0.5px solid var(--m-border)",
                  background: "var(--m-surface)",
                  color: "var(--m-ink-2)",
                  fontSize: 12,
                  fontWeight: 500,
                  gap: 4,
                }}
              >
                <Forward size={12.5} />
                <span>转发</span>
              </button>
            </div>
          </div>
        </header>

        {/* Body */}
        <div
          className="tp-scroll-y"
          style={{
            flex: 1,
            minHeight: 0,
            display: "flex",
            flexDirection: "column",
            background:
              previewKind === "video"
                ? "#0B0C0E"
                : previewKind === "image"
                  ? "var(--m-card-soft)"
                  : "var(--m-canvas)",
          }}
        >
          {loading ? (
            <div
              style={{
                flex: 1,
                display: "flex",
                flexDirection: "column",
                alignItems: "center",
                justifyContent: "center",
                gap: 8,
                color: "var(--m-ink-3)",
                fontSize: 13,
              }}
            >
              <Loader2 size={18} className="animate-spin" />
              <span>正在加载预览…</span>
            </div>
          ) : error ? (
            <div
              style={{
                flex: 1,
                display: "flex",
                flexDirection: "column",
                alignItems: "center",
                justifyContent: "center",
                gap: 10,
                padding: 24,
                textAlign: "center",
                color: "var(--m-ink-3)",
                fontSize: 13,
              }}
            >
              <span>{error}</span>
            </div>
          ) : previewKind === "image" && rawUrl ? (
            <div
              style={{
                flex: 1,
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                padding: 16,
              }}
            >
              <img
                src={rawUrl}
                alt={fileName}
                style={{
                  maxWidth: "100%",
                  maxHeight: "78vh",
                  borderRadius: 12,
                  border: "0.5px solid var(--m-border)",
                  objectFit: "contain",
                  display: "block",
                }}
              />
            </div>
          ) : previewKind === "video" && rawUrl ? (
            <div
              style={{
                flex: 1,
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
          ) : previewKind === "pdf" && rawUrl ? (
            <div style={{ flex: 1, minHeight: 420, display: "flex", flexDirection: "column" }}>
              <iframe
                src={rawUrl}
                title={fileName}
                style={{
                  flex: 1,
                  width: "100%",
                  minHeight: "74vh",
                  border: "none",
                  background: "#ffffff",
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
                  rel="noreferrer"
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
          ) : formattedText !== null ? (
            <div style={{ padding: "14px 16px 24px", display: "flex", flexDirection: "column", gap: 10 }}>
              {meta?.truncated && (
                <div
                  style={{
                    padding: "7px 10px",
                    borderRadius: 10,
                    background: "var(--m-subtle)",
                    fontSize: 11.5,
                    color: "var(--m-ink-2)",
                  }}
                >
                  文件较大，当前展示前 512 KB 内容。
                </div>
              )}
              <pre
                style={{
                  margin: 0,
                  padding: "12px 13px",
                  borderRadius: 12,
                  border: "0.5px solid var(--m-border)",
                  background: "var(--m-card-soft)",
                  color: "var(--m-ink)",
                  fontFamily: "var(--font-mono)",
                  fontSize: 12.5,
                  lineHeight: 1.58,
                  whiteSpace: "pre-wrap",
                  wordBreak: "break-word",
                  userSelect: "text",
                }}
              >
                {formattedText}
              </pre>
            </div>
          ) : (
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
                {target.artifact ? <FileCode2 size={22} /> : <FileText size={22} />}
              </span>
              <div style={{ fontSize: 14.5, fontWeight: 500, color: "var(--m-ink)" }}>{fileName}</div>
              <div style={{ fontSize: 12.5, color: "var(--m-ink-3)", maxWidth: 260, lineHeight: 1.5 }}>
                暂不支持内嵌预览此二进制格式，你可以转发给好友或下载原文件。
              </div>
              {(downloadUrl || rawUrl) && (
                <a
                  href={downloadUrl || rawUrl}
                  download={fileName}
                  target="_blank"
                  rel="noreferrer"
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
          )}
        </div>

        {/* Share Toast */}
        {shareToast && (
          <div
            role="status"
            style={{
              position: "fixed",
              left: "50%",
              bottom: 84,
              transform: "translateX(-50%)",
              zIndex: 140,
              padding: "8px 14px",
              borderRadius: 999,
              background: "var(--m-capsule-bg, #111315)",
              color: "var(--m-capsule-ink, #FFFFFF)",
              fontSize: 12.5,
              fontWeight: 500,
              boxShadow: "0 6px 20px rgba(0,0,0,0.18)",
              whiteSpace: "nowrap",
              pointerEvents: "none",
            }}
          >
            {shareToast}
          </div>
        )}

        {/* Bottom Action Bar: Copy (Primary) + Forward + Share + Download */}
        <div
          className="tp-hairline-t tp-safe-bottom"
          style={{
            background: "var(--m-surface)",
            padding: "10px 12px",
            display: "flex",
            alignItems: "center",
            gap: 8,
            flexShrink: 0,
          }}
        >
          <button
            type="button"
            disabled={copying}
            onClick={() => void handleCopyFile()}
            className="tp-tap"
            style={{
              flex: 1,
              minWidth: 0,
              height: 40,
              minHeight: 40,
              padding: "0 12px",
              borderRadius: 12,
              border: "none",
              background: copied ? "rgba(16, 185, 129, 0.92)" : "var(--m-capsule-bg)",
              color: copied ? "#FFFFFF" : "var(--m-capsule-ink)",
              fontSize: 13,
              fontWeight: 600,
              gap: 5,
              overflow: "hidden",
              opacity: copying ? 0.65 : 1,
            }}
          >
            {copying ? (
              <Loader2 size={14} className="animate-spin" style={{ flexShrink: 0 }} />
            ) : copied ? (
              <Check size={14} strokeWidth={2.4} style={{ flexShrink: 0 }} />
            ) : (
              <Copy size={14} style={{ flexShrink: 0 }} />
            )}
            <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
              {copied ? "已复制" : "复制"}
            </span>
          </button>

          <button
            type="button"
            onClick={() => onForward(target)}
            className="tp-tap"
            style={{
              height: 40,
              minHeight: 40,
              padding: "0 12px",
              borderRadius: 12,
              border: "0.5px solid var(--m-border)",
              background: "var(--m-subtle)",
              color: "var(--m-ink)",
              fontSize: 13,
              fontWeight: 500,
              gap: 5,
              flexShrink: 0,
            }}
          >
            <Forward size={14} style={{ flexShrink: 0 }} />
            <span>转发</span>
          </button>

          <button
            type="button"
            disabled={sharing}
            onClick={() => void handleExternalShare()}
            className="tp-tap"
            style={{
              height: 40,
              minHeight: 40,
              padding: "0 12px",
              borderRadius: 12,
              border: "0.5px solid var(--m-border)",
              background: "var(--m-subtle)",
              color: "var(--m-ink)",
              fontSize: 13,
              fontWeight: 500,
              gap: 5,
              flexShrink: 0,
            }}
          >
            {sharing ? (
              <Loader2 size={14} className="animate-spin" style={{ flexShrink: 0 }} />
            ) : (
              <Share2 size={14} style={{ flexShrink: 0 }} />
            )}
            <span>{sharing ? "分享中…" : "分享"}</span>
          </button>

          {(downloadUrl || rawUrl) && (
            <a
              href={downloadUrl || rawUrl}
              download={fileName}
              target="_blank"
              rel="noreferrer"
              aria-label="下载文件"
              className="tp-tap"
              style={{
                height: 40,
                minHeight: 40,
                padding: "0 12px",
                borderRadius: 12,
                border: "0.5px solid var(--m-border)",
                background: "var(--m-surface)",
                color: "var(--m-ink)",
                fontSize: 13,
                fontWeight: 500,
                textDecoration: "none",
                gap: 5,
                flexShrink: 0,
              }}
            >
              <Download size={14} />
              <span>下载</span>
            </a>
          )}
        </div>
      </div>
    </SwipeBackScreen>
  );
}
