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

  const handleDownload = async () => {
    if (!pdfUrl) return;
    try {
      const res = await fetch(pdfUrl);
      if (res.ok) {
        const blob = await res.blob();
        const objectUrl = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = objectUrl;
        a.download = fileName.endsWith(".pdf") ? fileName : `${fileName}.pdf`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1500);
        return;
      }
    } catch {
      // Fallback to direct anchor download below
    }
    const a = document.createElement("a");
    a.href = pdfUrl;
    a.download = fileName.endsWith(".pdf") ? fileName : `${fileName}.pdf`;
    a.target = "_blank";
    a.rel = "noopener noreferrer";
    document.body.appendChild(a);
    a.click();
    a.remove();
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
            disabled={!pdfUrl}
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
            disabled={!pdfUrl}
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
      {pdfUrl ? (
        <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden" style={{ background: "var(--bg-subtle)" }}>
          <iframe
            src={pdfUrl}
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
            该文档缺少有效的 PDF 文件地址，可能是尚未完成同步或原始附件已被移除。
          </div>
        </div>
      )}
    </div>
  );
}
