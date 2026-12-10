import type { DocItem } from "@3pace/shared";
import { Download, FileText } from "lucide-react";
import { useEffect, useState } from "react";
import { formatPdfBytes } from "./docTemplates.ts";
import { PdfReader } from "./pdf/PdfReader.tsx";
import { resolvePdfUrl } from "./pdf/pdfDocumentLoader.ts";
import { ensurePdfStyles } from "./pdf/pdfStyles.ts";
import { usePdfDocument } from "./pdf/usePdfDocument.ts";
import { EditorShellToolbar } from "./shell/editorShellBridge.tsx";
import { useHeadVersionId } from "./shell/headVersion.ts";

export interface PdfFileViewerProps {
  doc: DocItem;
  readOnly?: boolean;
}

/**
 * Hosted PDF reader (Track 7): pdf.js canvas virtual pages + real text layer + full-text search + independent
 * JSON annotation layer stored in doc.content (Vault-versioned). Tools live in the 44px EditorShell bar.
 */
export function PdfFileViewer({ doc, readOnly = false }: PdfFileViewerProps) {
  const pdfUrl = resolvePdfUrl(doc.pdfUrl);
  const fileName = doc.pdfFileName?.trim() || `${doc.title || "未命名文档"}.pdf`;
  const [attempt, setAttempt] = useState(0);
  const state = usePdfDocument(pdfUrl, attempt);
  const headVersionId = useHeadVersionId(doc.id);
  useEffect(() => ensurePdfStyles(), []);

  if (state.status === "ready") {
    return (
      <PdfReader
        key={`${doc.id}:${attempt}`}
        doc={doc}
        pdf={state.doc}
        bytes={state.bytes}
        firstPage={state.firstPage}
        readOnly={readOnly}
        fileName={fileName}
        headVersionId={headVersionId}
      />
    );
  }

  const sizeLabel = formatPdfBytes(doc.pdfSizeBytes);
  const loading = state.status === "loading";
  const tooLarge = state.status === "too_large";
  const errorDetail = state.status === "error" ? state.message?.trim() : undefined;
  const handleDownloadPdf = () => {
    if (!pdfUrl) return;
    const dlUrl = pdfUrl.includes("?") ? `${pdfUrl}&download=1` : `${pdfUrl}?download=1`;
    const a = document.createElement("a");
    a.href = dlUrl;
    a.download = fileName.toLowerCase().endsWith(".pdf") ? fileName : `${fileName}.pdf`;
    a.style.display = "none";
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
  };
  return (
    <div className="flex h-full min-h-0 flex-1 flex-col overflow-hidden" style={{ background: "var(--bg-canvas)" }}>
      <EditorShellToolbar className="flex shrink-0 items-center justify-end gap-2 px-3 py-1.5" style={{ borderBottom: "0.5px solid var(--edge-hairline)" }}>
        {sizeLabel ? (
          <span className="tp-tabular text-[11.5px]" style={{ color: "var(--ink-tertiary)" }}>
            {sizeLabel}
          </span>
        ) : null}
        <button
          type="button"
          disabled={!pdfUrl}
          onClick={handleDownloadPdf}
          className="tp-press inline-flex h-7 items-center gap-1.5 rounded-[7px] border-0 bg-transparent px-2.5 text-[12.5px] hover:bg-[var(--bg-subtle)] disabled:opacity-40"
          style={{ color: "var(--ink-secondary)" }}
        >
          <Download size={13.5} strokeWidth={1.7} />
          <span>下载 PDF</span>
        </button>
      </EditorShellToolbar>
      {loading ? (
        <div role="status" className="flex flex-1 items-center justify-center text-[12.5px]" style={{ color: "var(--ink-tertiary)" }}>
          正在加载 PDF…
        </div>
      ) : (
        <div className="flex flex-1 flex-col items-center justify-center gap-2.5 px-6 text-center">
          <div
            className="flex h-12 w-12 items-center justify-center rounded-[14px]"
            style={{ background: "var(--bg-subtle)", border: "0.5px solid var(--edge-hairline)", color: "var(--ink-tertiary)" }}
          >
            <FileText size={22} strokeWidth={1.55} />
          </div>
          <div style={{ fontSize: 14, fontWeight: 500, color: "var(--ink-primary)" }}>
            {tooLarge ? "PDF 过大，建议下载后查看" : "暂时无法预览该 PDF 文件"}
          </div>
          <div style={{ fontSize: 12, color: "var(--ink-tertiary)", maxWidth: 340, lineHeight: 1.55 }}>
            {tooLarge ? "超过 200MB 的文件不在应用内渲染，以免占用过多内存。" : "请检查网络后重试，或重新上传 PDF 附件。"}
          </div>
          {errorDetail ? (
            <div
              className="font-mono-code max-w-[420px] break-all rounded-[8px] px-2.5 py-1 text-[11px]"
              style={{ background: "var(--bg-subtle)", color: "var(--ink-muted)", border: "0.5px solid var(--edge-hairline)" }}
            >
              {errorDetail}
            </div>
          ) : null}
          {pdfUrl && !tooLarge ? (
            <button
              type="button"
              onClick={() => setAttempt((n) => n + 1)}
              className="tp-press mt-1 h-8 rounded-full border-0 px-3.5 text-[12.5px]"
              style={{ background: "var(--accent)", color: "var(--accent-ink)" }}
            >
              重试加载 PDF
            </button>
          ) : null}
        </div>
      )}
    </div>
  );
}
