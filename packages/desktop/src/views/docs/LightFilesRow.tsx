import type { DocItem } from "@3pace/shared";
import {
  Check,
  Copy,
  File,
  FileCode2,
  FileSpreadsheet,
  FileText,
  FolderOpen,
  Image as ImageIcon,
  Presentation,
  Trash2,
} from "lucide-react";
import { memo, type DragEvent, type KeyboardEvent, type MouseEvent } from "react";
import {
  classifyDoc,
  formatFileSize,
  formatRelativeTime,
  LIGHT_FILE_CATEGORY_LABELS,
  resolveDocFileName,
  resolveDocFileSize,
  resolveDocFileUrl,
  type LightFileCategory,
} from "./LightFilesModel.ts";

export interface LightFilesRowProps {
  doc: DocItem;
  now: number;
  localPath: string | null;
  hasRevealBridge: boolean;
  copied: boolean;
  deleting: boolean;
  onOpen: (doc: DocItem) => void;
  onHover: (docId: string) => void;
  onDragOut: (doc: DocItem, event: DragEvent<HTMLDivElement>) => void;
  onRevealInFinder: (doc: DocItem, path: string) => void;
  onCopyPath: (doc: DocItem, text: string) => void;
  onDelete: (doc: DocItem) => void;
}

function renderCategoryIcon(category: LightFileCategory, doc: DocItem) {
  const iconProps = { size: 16, strokeWidth: 1.75, "aria-hidden": true as const };
  switch (category) {
    case "doc":
      return doc.kind === "code" ? (
        <FileCode2 {...iconProps} style={{ color: "var(--ink-secondary)" }} />
      ) : (
        <FileText {...iconProps} style={{ color: "var(--ink-primary)" }} />
      );
    case "sheet":
      return <FileSpreadsheet {...iconProps} style={{ color: "var(--status-online)" }} />;
    case "slide":
      return <Presentation {...iconProps} style={{ color: "var(--status-warning)" }} />;
    case "image":
      return <ImageIcon {...iconProps} style={{ color: "var(--ink-secondary)" }} />;
    case "pdf":
      return <FileText {...iconProps} style={{ color: "var(--status-danger)" }} />;
    case "file":
    default:
      return <File {...iconProps} style={{ color: "var(--ink-tertiary)" }} />;
  }
}

export const LightFilesRow = memo(function LightFilesRow({
  doc,
  now,
  localPath,
  hasRevealBridge,
  copied,
  deleting,
  onOpen,
  onHover,
  onDragOut,
  onRevealInFinder,
  onCopyPath,
  onDelete,
}: LightFilesRowProps) {
  const category = classifyDoc(doc);
  const categoryLabel = LIGHT_FILE_CATEGORY_LABELS[category];
  const title = (doc.title || resolveDocFileName(doc)).trim();
  const sizeText = formatFileSize(resolveDocFileSize(doc));
  const timeText = formatRelativeTime(doc.updatedAt || doc.createdAt, now);
  const ownerText = (doc.ownerName || "—").trim() || "—";
  const copyTarget = localPath ?? (resolveDocFileUrl(doc) || title);
  const canReveal = hasRevealBridge && Boolean(localPath);

  const handleKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      onOpen(doc);
    }
  };

  const stopAndRun = (e: MouseEvent, fn: () => void) => {
    e.stopPropagation();
    fn();
  };

  return (
    <div
      role="button"
      tabIndex={0}
      draggable
      onClick={() => onOpen(doc)}
      onKeyDown={handleKeyDown}
      onPointerEnter={() => onHover(doc.id)}
      onDragStart={(e) => onDragOut(doc, e)}
      className="tp-row group flex h-[44px] w-full items-center gap-3 px-3 text-left select-none"
      style={{
        borderBottom: "0.5px solid var(--edge-hairline)",
        borderRadius: 0,
        opacity: deleting ? 0.5 : 1,
      }}
    >
      {/* Icon + Title */}
      <div className="flex min-w-0 flex-1 items-center gap-2.5">
        <span
          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-[7px]"
          style={{
            background: "var(--bg-panel)",
            border: "0.5px solid var(--edge-hairline)",
          }}
        >
          {renderCategoryIcon(category, doc)}
        </span>
        <span
          className="truncate text-[13.5px] font-medium"
          style={{ color: "var(--ink-primary)" }}
          title={title}
        >
          {title}
        </span>
      </div>

      {/* Category */}
      <div className="hidden w-[64px] shrink-0 sm:flex sm:items-center">
        <span
          className="inline-flex items-center rounded-[6px] px-2 py-0.5 text-[11.5px]"
          style={{
            background: "var(--bg-subtle)",
            color: "var(--ink-secondary)",
          }}
        >
          {categoryLabel}
        </span>
      </div>

      {/* Size */}
      <div
        className="tp-tabular hidden w-[76px] shrink-0 text-right text-[12.5px] md:block"
        style={{ color: "var(--ink-tertiary)" }}
      >
        {sizeText}
      </div>

      {/* Relative Time */}
      <div
        className="tp-tabular hidden w-[92px] shrink-0 text-right text-[12.5px] sm:block"
        style={{ color: "var(--ink-tertiary)" }}
      >
        {timeText}
      </div>

      {/* Owner */}
      <div
        className="hidden w-[112px] shrink-0 truncate text-right text-[12.5px] lg:block"
        style={{ color: "var(--ink-tertiary)" }}
        title={ownerText}
      >
        {ownerText}
      </div>

      {/* Hover Actions: Reveal in Finder, Copy path, Delete */}
      <div
        className="flex w-[88px] shrink-0 items-center justify-end gap-1 opacity-0 transition-opacity duration-150 group-focus-within:opacity-100 group-hover:opacity-100"
        onClick={(e) => e.stopPropagation()}
      >
        {canReveal && localPath ? (
          <button
            type="button"
            className="tp-icon-btn tp-icon-btn-sm"
            title="在访达中显示"
            aria-label="在访达中显示"
            onClick={(e) => stopAndRun(e, () => onRevealInFinder(doc, localPath))}
          >
            <FolderOpen size={14} strokeWidth={1.75} aria-hidden />
          </button>
        ) : null}

        <button
          type="button"
          className="tp-icon-btn tp-icon-btn-sm"
          title={copied ? "已复制路径" : "复制路径"}
          aria-label="复制路径"
          onClick={(e) => stopAndRun(e, () => onCopyPath(doc, copyTarget))}
        >
          {copied ? (
            <Check size={14} strokeWidth={2} style={{ color: "var(--status-online)" }} aria-hidden />
          ) : (
            <Copy size={14} strokeWidth={1.75} aria-hidden />
          )}
        </button>

        <button
          type="button"
          className="tp-icon-btn tp-icon-btn-sm"
          title="删除文件"
          aria-label="删除文件"
          disabled={deleting}
          style={{ color: "var(--status-danger)" }}
          onClick={(e) => stopAndRun(e, () => onDelete(doc))}
        >
          <Trash2 size={14} strokeWidth={1.75} aria-hidden />
        </button>
      </div>
    </div>
  );
});
