import type { DocItem } from "@3pace/shared";
import { getDocExportUrl } from "../../lib/api.ts";

export type LightFileCategory = "doc" | "sheet" | "slide" | "image" | "pdf" | "file";
export type LightFileFilter = "all" | LightFileCategory;

export interface LightFileCategoryChip {
  id: LightFileFilter;
  label: string;
}

export const LIGHT_FILE_CATEGORY_CHIPS: readonly LightFileCategoryChip[] = [
  { id: "all", label: "全部" },
  { id: "doc", label: "文档" },
  { id: "sheet", label: "表格" },
  { id: "slide", label: "演示" },
  { id: "image", label: "图片" },
  { id: "pdf", label: "PDF" },
  { id: "file", label: "文件" },
];

export const LIGHT_FILE_CATEGORY_LABELS: Record<LightFileCategory, string> = {
  doc: "文档",
  sheet: "表格",
  slide: "演示",
  image: "图片",
  pdf: "PDF",
  file: "文件",
};

export const LIGHT_FILES_PAGE_SIZE = 300;

const DOC_MIME_SET = new Set([
  "text/markdown",
  "text/x-markdown",
  "text/plain",
  "application/msword",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
]);

const SHEET_MIME_SET = new Set([
  "text/csv",
  "text/tab-separated-values",
  "application/csv",
  "application/vnd.ms-excel",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
]);

const SLIDE_MIME_SET = new Set([
  "application/vnd.ms-powerpoint",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation",
]);

function extractExtension(name?: string | null): string {
  if (!name) return "";
  const clean = name.split(/[?#]/)[0] ?? "";
  const idx = clean.lastIndexOf(".");
  if (idx <= 0 || idx === clean.length - 1) return "";
  return clean.slice(idx).toLowerCase();
}

function normalizedMime(doc: DocItem): string {
  return (doc.fileMime ?? "").trim().toLowerCase().split(";")[0]!.trim();
}

/**
 * Pure classifier mapping a DocItem into one of the six lightweight Files categories.
 */
export function classifyDoc(doc: DocItem): LightFileCategory {
  const mime = normalizedMime(doc);
  const ext = extractExtension(doc.fileName || doc.pdfFileName || doc.title);

  // PDF: pdf, pdf_template, or application/pdf
  if (
    doc.kind === "pdf" ||
    doc.kind === "pdf_template" ||
    mime === "application/pdf" ||
    ext === ".pdf"
  ) {
    return "pdf";
  }

  // Image: fileMime starting with image/
  if (mime.startsWith("image/")) {
    return "image";
  }

  // Sheet: sheet, plus xlsx/csv
  if (
    doc.kind === "sheet" ||
    SHEET_MIME_SET.has(mime) ||
    mime.includes("spreadsheet") ||
    mime.includes("excel") ||
    ext === ".xlsx" ||
    ext === ".xls" ||
    ext === ".csv"
  ) {
    return "sheet";
  }

  // Slide / Presentation: slide, board, design, plus pptx
  if (
    doc.kind === "slide" ||
    doc.kind === "board" ||
    doc.kind === "design" ||
    SLIDE_MIME_SET.has(mime) ||
    mime.includes("presentation") ||
    mime.includes("powerpoint") ||
    ext === ".pptx" ||
    ext === ".ppt"
  ) {
    return "slide";
  }

  // Document: doc, code, plus file with md/txt/docx fileMime
  if (doc.kind === "doc" || doc.kind === "code") {
    return "doc";
  }
  if (
    doc.kind === "file" &&
    (DOC_MIME_SET.has(mime) ||
      mime.includes("markdown") ||
      mime.includes("wordprocessingml") ||
      ext === ".md" ||
      ext === ".markdown" ||
      ext === ".txt" ||
      ext === ".docx" ||
      ext === ".doc")
  ) {
    return "doc";
  }

  // Fallback: everything else, including media and generic files
  return "file";
}

/**
 * Drops folders, applies category + case-insensitive search filter
 * (matching title, fileName, ownerName), and sorts by updatedAt desc then createdAt desc.
 */
export function filterAndSortDocs(
  docs: readonly DocItem[],
  category: LightFileFilter,
  query: string,
): DocItem[] {
  const trimmedQuery = query.trim().toLowerCase();
  const matched: DocItem[] = [];

  for (let i = 0; i < docs.length; i += 1) {
    const doc = docs[i]!;
    if (doc.kind === "folder") continue;
    if (category !== "all" && classifyDoc(doc) !== category) continue;

    if (trimmedQuery) {
      const titleMatch = (doc.title ?? "").toLowerCase().includes(trimmedQuery);
      const fileNameMatch = (doc.fileName ?? doc.pdfFileName ?? "").toLowerCase().includes(trimmedQuery);
      const ownerMatch = (doc.ownerName ?? "").toLowerCase().includes(trimmedQuery);
      if (!titleMatch && !fileNameMatch && !ownerMatch) continue;
    }

    matched.push(doc);
  }

  matched.sort((a, b) => {
    const updDiff = (b.updatedAt || 0) - (a.updatedAt || 0);
    if (updDiff !== 0) return updDiff;
    const crtDiff = (b.createdAt || 0) - (a.createdAt || 0);
    if (crtDiff !== 0) return crtDiff;
    return a.id.localeCompare(b.id);
  });

  return matched;
}

export function countNonFolderDocs(docs: readonly DocItem[]): number {
  let count = 0;
  for (let i = 0; i < docs.length; i += 1) {
    if (docs[i]!.kind !== "folder") count += 1;
  }
  return count;
}

export function resolveDocFileName(doc: DocItem): string {
  const raw = doc.fileName || doc.pdfFileName || doc.title || "未命名文件";
  return raw.trim() || "未命名文件";
}

export function resolveDocFileMime(doc: DocItem): string {
  if (doc.fileMime && doc.fileMime.trim()) return doc.fileMime.trim();
  if (doc.kind === "pdf" || doc.kind === "pdf_template") return "application/pdf";
  if (doc.kind === "sheet") return "text/csv";
  if (doc.kind === "doc") return "text/markdown";
  if (doc.kind === "code") return "text/plain";
  return "application/octet-stream";
}

export function resolveDocFileSize(doc: DocItem): number | null {
  if (typeof doc.fileSizeBytes === "number" && Number.isFinite(doc.fileSizeBytes) && doc.fileSizeBytes >= 0) {
    return doc.fileSizeBytes;
  }
  if (typeof doc.pdfSizeBytes === "number" && Number.isFinite(doc.pdfSizeBytes) && doc.pdfSizeBytes >= 0) {
    return doc.pdfSizeBytes;
  }
  return null;
}

export function resolveDocFileUrl(doc: DocItem): string {
  if (doc.fileUrl && doc.fileUrl.trim()) return doc.fileUrl.trim();
  if (doc.pdfUrl && doc.pdfUrl.trim()) return doc.pdfUrl.trim();
  if (doc.kind === "sheet") return getDocExportUrl(doc.id, "csv");
  if (doc.kind === "pdf" || doc.kind === "pdf_template") return getDocExportUrl(doc.id, "pdf");
  if (doc.kind === "doc" || doc.kind === "code") return getDocExportUrl(doc.id, "md");
  return "";
}

export function formatFileSize(bytes?: number | null): string {
  if (bytes == null || !Number.isFinite(bytes) || bytes < 0) return "—";
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb < 10 ? kb.toFixed(1) : Math.round(kb)} KB`;
  const mb = kb / 1024;
  if (mb < 1024) return `${mb < 10 ? mb.toFixed(1) : Math.round(mb)} MB`;
  const gb = mb / 1024;
  return `${gb.toFixed(2)} GB`;
}

export function formatRelativeTime(ts?: number | null, now = Date.now()): string {
  if (!ts || !Number.isFinite(ts)) return "—";
  const diffSec = Math.max(0, Math.floor((now - ts) / 1000));
  if (diffSec < 60) return "刚刚";
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin} 分钟前`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr} 小时前`;
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay < 30) return `${diffDay} 天前`;
  const d = new Date(ts);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  const currentYear = new Date(now).getFullYear();
  return y === currentYear ? `${m}-${day}` : `${y}-${m}-${day}`;
}
