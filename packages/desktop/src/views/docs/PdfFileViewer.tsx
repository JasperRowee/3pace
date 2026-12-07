import { useEffect, useState } from "react";
import type { DocItem } from "@3pace/shared";
import { Download, ExternalLink, FileText, Globe, Share2 } from "lucide-react";
import { formatPdfBytes } from "./docTemplates.ts";

const API_ORIGIN =
  typeof window !== "undefined" && window.location.protocol === "file:" ? "http://127.0.0.1:19300" : "";

function resolvePdfUrl(raw?: string | null): string {
  if (!raw) return "";
  const trimmed = raw.trim();
  if (!trimmed) return "";
  if (
    trimmed.startsWith("http://") ||
    trimmed.startsWith("https://") ||
    trimmed.startsWith("blob:") ||
    trimmed.startsWith("data:")
  ) {
    return trimmed;
  }
  if (trimmed.startsWith("/")) {
    return `${API_ORIGIN}${trimmed}`;
  }
  return `${API_ORIGIN}/${trimmed}`;
}

export interface PdfFileViewerProps {
  doc: DocItem;
  readOnly?: boolean;
  onOpenShare?: () => void;
}

export function PdfFileViewer({ doc, readOnly = false, onOpenShare }: PdfFileViewerProps) {
  const pdfUrl = resolvePdfUrl(doc.pdfUrl);
  const fileName = doc.pdfFileName?.trim() || `${doc.title || "未命名文档"}.pdf`;
  const sizeLabel = formatPdfBytes(doc.pdfSizeBytes);

  const [attempt, setAttempt] = useState(0);
  const [attachment, setAttachment] = useState<{ source: string; attempt: number; url: string } | null>(null);
  const current = attachment?.source === pdfUrl && attachment.attempt === attempt ? attachment : null;
  const availableUrl = current?.url;
  useEffect(() => {
    if (!pdfUrl) return;
    const controller = new AbortController();
    let objectUrl = "";
    async function load() {
      try {
        const response = await fetch(pdfUrl, { signal: controller.signal });
        if (!response.ok) throw new Error("PDF unavailable");
        const blob = await response.blob();
        const header = await blob.slice(0, 1024).text();
        if (!header.includes("%PDF-")) throw new Error("Invalid PDF attachment");
        if (controller.signal.aborted) return;
        objectUrl = URL.createObjectURL(blob.slice(0, blob.size, "application/pdf"));
      } catch {
        if (controller.signal.aborted) return;
      }
      setAttachment({ source: pdfUrl, attempt, url: objectUrl });
    }
    void load();
    return () => {
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [pdfUrl, attempt]);

  const handleDownload = () => {
    if (!availableUrl) return;
    const a = document.createElement("a");
    a.href = availableUrl;
    a.download = fileName.endsWith(".pdf") ? fileName : `${fileName}.pdf`;
    a.click();
  };

  const handleOpenInNewWindow = () => {
    if (!pdfUrl) return;
    window.open(pdfUrl, "_blank", "noopener,noreferrer");
  };

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col overflow-hidden" style={{ background: "var(--bg-canvas)" }}>
      {/* Minimal macOS hairline PDF toolbar */}
      <div
        className="flex h-[42px] shrink-0 items-center justify-between gap-3 px-4"
        style={{
          background: "var(--bg-elevated)",
          borderBottom: "0.5px solid var(--edge-hairline)",
        }}
      >
        <div className="flex min-w-0 items-center gap-2">
          <span
            className="inline-flex shrink-0 items-center rounded-[5px] px-1.5 py-0.5"
            style={{
              background: "rgba(220, 38, 38, 0.08)",
              color: "#C82333",
              fontSize: 10.5,
              fontWeight: 600,
              letterSpacing: "0.02em",
            }}
          >
            PDF
          </span>
          <span
            className="truncate"
            style={{ fontSize: 13, fontWeight: 500, color: "var(--ink-primary)" }}
            title={fileName}
          >
            {fileName}
          </span>
          {sizeLabel ? (
            <span
              className="tp-tabular shrink-0 rounded-full px-2 py-0.5"
              style={{
                border: "0.5px solid var(--edge-hairline)",
                fontSize: 11,
                fontWeight: 450,
                color: "var(--ink-tertiary)",
              }}
            >
              {sizeLabel}
            </span>
          ) : null}
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          <button
            type="button"
            disabled={!availableUrl}
            onClick={() => void handleDownload()}
            className="tp-press inline-flex h-[28px] cursor-pointer items-center gap-1.5 rounded-[7px] bg-transparent px-2.5 transition-colors hover:bg-[var(--bg-subtle)] disabled:cursor-not-allowed disabled:opacity-45"
            style={{
              border: "0.5px solid var(--edge-hairline)",
              fontSize: 12,
              fontWeight: 500,
              color: "var(--ink-primary)",
            }}
          >
            <Download size={13} strokeWidth={1.7} />
            <span>下载 PDF</span>
          </button>

          <button
            type="button"
            disabled={!availableUrl}
            onClick={handleOpenInNewWindow}
            className="tp-press inline-flex h-[28px] cursor-pointer items-center gap-1.5 rounded-[7px] bg-transparent px-2.5 transition-colors hover:bg-[var(--bg-subtle)] disabled:cursor-not-allowed disabled:opacity-45"
            style={{
              border: "0.5px solid var(--edge-hairline)",
              fontSize: 12,
              fontWeight: 450,
              color: "var(--ink-secondary)",
            }}
          >
            <ExternalLink size={13} strokeWidth={1.7} />
            <span>新窗口打开</span>
          </button>

          {onOpenShare && !readOnly ? (
            <button
              type="button"
              onClick={onOpenShare}
              className="tp-press inline-flex h-[28px] cursor-pointer items-center gap-1.5 rounded-[7px] bg-transparent px-2.5 transition-colors hover:bg-[var(--bg-subtle)]"
              style={{
                border: "0.5px solid var(--edge-hairline)",
                fontSize: 12,
                fontWeight: 450,
                color: "var(--ink-secondary)",
              }}
            >
              {doc.visibility === "shared" ? (
                <Globe size={13} strokeWidth={1.7} />
              ) : (
                <Share2 size={13} strokeWidth={1.7} />
              )}
              <span>共享</span>
            </button>
          ) : null}
        </div>
      </div>

      {/* Full-height inline PDF viewer or clean fallback */}
      {pdfUrl && !current ? <div role="status">正在加载 PDF…</div> : availableUrl ? (
        <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden" style={{ background: "var(--bg-subtle)" }}>
          <iframe
            src={availableUrl}
            title={fileName}
            className="h-full w-full flex-1 border-0"
            style={{ background: "var(--bg-subtle)" }}
          />
        </div>
      ) : (
        <div className="flex flex-1 flex-col items-center justify-center gap-2.5 px-6 text-center">
          <div
            className="flex h-12 w-12 items-center justify-center rounded-[14px]"
            style={{
              background: "var(--bg-subtle)",
              border: "0.5px solid var(--edge-hairline)",
              color: "var(--ink-tertiary)",
            }}
          >
            <FileText size={22} strokeWidth={1.55} />
          </div>
          <div style={{ fontSize: 14, fontWeight: 500, color: "var(--ink-primary)" }}>
            暂时无法预览该 PDF 文件
          </div>
          <div style={{ fontSize: 12, color: "var(--ink-tertiary)", maxWidth: 340, lineHeight: 1.55 }}>
            请检查网络后重试，或重新上传 PDF 附件。
          </div>
          {pdfUrl && <button type="button" onClick={() => setAttempt(n => n + 1)}>重试加载 PDF</button>}
        </div>
      )}
    </div>
  );
}
