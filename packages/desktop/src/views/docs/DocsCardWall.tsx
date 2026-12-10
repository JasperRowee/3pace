import {
  canFileAccessManage,
  canFileAccessWrite,
  normalizeFileAccessLevel,
  type DocItem,
  type DocKind,
  type Friend,
  type MountedFolder,
  type Project,
  type UserProfile,
} from "@3pace/shared";
import { Button, Modal, cn } from "@3pace/ui";
import {
  ArrowLeft,
  Check,
  CheckSquare,
  ChevronDown,
  ChevronRight,
  Clapperboard,
  Copy,
  File,
  FileArchive,
  FileCheck2,
  FileCode2,
  FileDown,
  FileImage,
  FileSpreadsheet,
  FileText,
  Folder,
  FolderGit2,
  FolderInput,
  FolderOpen,
  FolderPlus,
  Forward,
  History,
  LayoutGrid,
  List as ListIcon,
  Sparkles,
  Users,
  Wand2,
  Globe,
  Home,
  Loader2,
  Lock,
  PenTool,
  Pencil,
  Plus,
  Presentation,
  Search,
  Table2,
  Tag,
  Trash2,
  Upload,
  Workflow,
  X,
} from "lucide-react";
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type DragEvent,
  type MouseEvent,
} from "react";
import { EmptyState } from "../../components/Page.tsx";
import { ProjectLogo } from "../../components/ProjectLogo.tsx";
import { copyItemsToSystemClipboard, desktopApi, getDocExportUrl, normalizeNodeId } from "../../lib/api.ts";
import { useAppState } from "../../state/AppStateContext.tsx";
import { ForwardMessageModal, type ForwardMessageTarget } from "../messages/ForwardMessageModal.tsx";
import { isDocSharedWithMe, navCategory, type DocsNavFilter } from "./DocsLeftTree.tsx";
import { BatchShareDialog } from "./files/BatchShareDialog.tsx";
import { FileAiActions } from "./files/FileAiActions.tsx";
import { stripSnippetMarkup } from "./files/fileCenterApi.ts";
import { useFileAiDelivery } from "./files/useFileAiDelivery.ts";
import { FileListView } from "./files/FileListView.tsx";
import { RenameReviewPanel } from "./files/RenameReviewPanel.tsx";
import { TrashView } from "./files/TrashView.tsx";
import { UnifiedBrowser } from "./files/UnifiedBrowser.tsx";
import { defaultUnifiedLoaders } from "./files/unifiedLoaders.ts";
import { locationForRow, type FileLocation } from "./files/unifiedNav.ts";
import { UploadPanel } from "./files/UploadPanel.tsx";
import { UploadQueue, type UploadItem } from "./files/uploadQueue.ts";
import { useDocSearch } from "./files/useDocSearch.ts";
import {
  docToRow,
  mountedFolderToRow,
  readViewMode,
  sortRows,
  writeViewMode,
  type FileRow,
  type SortSpec,
  type ViewMode,
} from "./files/vfs.ts";
import { VersionsPopover } from "./shell/VersionsPopover.tsx";
import {
  DOC_KIND_LABEL,
  computePdfTotals,
  formatMoney,
  formatPdfBytes,
  getDefaultDocCreatePayload,
  getDocFileExtension,
  isDocVisibleInCategory,
  isFileDoc,
  isFolderDoc,
  isZipFileDoc,
  parseMediaStoryboard,
  parsePdfTemplateData,
  readFileAsBase64,
  resolveDocAssetUrl,
  type DocItemWithFile,
} from "./docTemplates.ts";

const DOC_DRAG_MIME = "application/x-3pace-doc-ids";
function inferUploadMime(file: File): string {
  if (file.type && file.type.trim()) return file.type;
  const ext = getDocFileExtension(file.name);
  switch (ext) {
    case "pdf":
      return "application/pdf";
    case "zip":
      return "application/zip";
    case "docx":
      return "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
    case "xlsx":
      return "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
    case "pptx":
      return "application/vnd.openxmlformats-officedocument.presentationml.presentation";
    case "csv":
      return "text/csv";
    case "md":
      return "text/markdown";
    case "txt":
      return "text/plain";
    case "png":
      return "image/png";
    case "jpg":
    case "jpeg":
      return "image/jpeg";
    default:
      return "application/octet-stream";
  }
}

function stripFileExtension(fileName: string): string {
  const trimmed = fileName.trim();
  const dot = trimmed.lastIndexOf(".");
  if (dot <= 0) return trimmed || "未命名文件";
  return trimmed.slice(0, dot) || trimmed;
}

const API_ORIGIN =
  typeof window !== "undefined" && window.location.protocol === "file:" ? "http://127.0.0.1:19300" : "";

const PRIMARY_CREATE_ITEMS: ReadonlyArray<{
  kind: DocKind;
  label: string;
  desc: string;
  Icon: typeof FileText;
}> = [
  { kind: "doc", label: "文档", desc: "Markdown / 富文本双视图文档", Icon: FileText },
  { kind: "sheet", label: "表格", desc: "万行虚拟化电子表格 + 看板视图", Icon: Table2 },
  { kind: "pdf_template", label: "PDF 模板", desc: "A4 矢量发票 / 报价单 / 协议 / 周报", Icon: FileCheck2 },
  { kind: "folder", label: "文件夹", desc: "多层嵌套整理文档、表格与附件", Icon: Folder },
];

const EXPERIMENTAL_CREATE_ITEMS: ReadonlyArray<{
  kind: DocKind;
  label: string;
  desc: string;
  Icon: typeof FileText;
}> = [
  { kind: "board", label: "白板", desc: "自由流程图与架构节点白板", Icon: Workflow },
  { kind: "slide", label: "幻灯片", desc: "多页幻灯片与讲稿", Icon: Presentation },
  { kind: "design", label: "UI 画布", desc: "响应式界面原型与样式检查器", Icon: PenTool },
  { kind: "media", label: "媒体分镜", desc: "多镜头分镜脚本与视频导演台", Icon: Clapperboard },
];

const KIND_ICON: Record<string, typeof FileText> = {
  doc: FileText,
  sheet: Table2,
  pdf: FileText,
  pdf_template: FileCheck2,
  board: Workflow,
  slide: Presentation,
  design: PenTool,
  code: FileCode2,
  media: Clapperboard,
  file: FileArchive,
  folder: Folder,
};

const KIND_LABEL: Record<string, string> = DOC_KIND_LABEL;

const IMAGE_FILE_EXTS = new Set(["png", "jpg", "jpeg", "webp", "gif", "svg", "bmp", "ico"]);
const SPREADSHEET_FILE_EXTS = new Set(["xlsx", "xls", "csv", "tsv", "numbers"]);
const DOC_FILE_EXTS = new Set(["doc", "docx", "md", "markdown", "txt", "rtf", "pages"]);
const CODE_FILE_EXTS = new Set(["js", "jsx", "ts", "tsx", "py", "json", "html", "css", "sql", "sh", "yml", "yaml", "xml", "go", "rs"]);

function isImageFileDoc(doc: DocItem): boolean {
  if (!isFileDoc(doc)) return false;
  const f = doc as DocItemWithFile;
  const mime = (f.fileMime ?? "").toLowerCase();
  if (mime.startsWith("image/")) return true;
  const ext = getDocFileExtension(f.fileName || doc.title);
  return IMAGE_FILE_EXTS.has(ext);
}

function getFileTypeVisual(doc: DocItem): {
  Icon: typeof FileText;
  color: string;
  bg: string;
  border: string;
} {
  if (isFolderDoc(doc)) {
    return {
      Icon: Folder,
      color: "#64748B",
      bg: "rgba(100, 116, 139, 0.08)",
      border: "rgba(100, 116, 139, 0.18)",
    };
  }
  if (doc.kind === "pdf" || doc.kind === "pdf_template") {
    return {
      Icon: doc.kind === "pdf_template" ? FileCheck2 : FileText,
      color: "#E11D48",
      bg: "rgba(225, 29, 72, 0.09)",
      border: "rgba(225, 29, 72, 0.22)",
    };
  }
  if (doc.kind === "sheet") {
    return {
      Icon: FileSpreadsheet,
      color: "#059669",
      bg: "rgba(5, 150, 105, 0.10)",
      border: "rgba(5, 150, 105, 0.22)",
    };
  }
  if (doc.kind === "code") {
    return {
      Icon: FileCode2,
      color: "#4F46E5",
      bg: "rgba(79, 70, 229, 0.10)",
      border: "rgba(79, 70, 229, 0.22)",
    };
  }
  if (doc.kind === "slide") {
    return {
      Icon: Presentation,
      color: "#EA580C",
      bg: "rgba(234, 88, 12, 0.10)",
      border: "rgba(234, 88, 12, 0.22)",
    };
  }
  if (doc.kind === "board") {
    return {
      Icon: Workflow,
      color: "#0D9488",
      bg: "rgba(13, 148, 136, 0.10)",
      border: "rgba(13, 148, 136, 0.22)",
    };
  }
  if (doc.kind === "design") {
    return {
      Icon: PenTool,
      color: "#9333EA",
      bg: "rgba(147, 51, 234, 0.10)",
      border: "rgba(147, 51, 234, 0.22)",
    };
  }
  if (doc.kind === "media") {
    return {
      Icon: Clapperboard,
      color: "#DB2777",
      bg: "rgba(219, 39, 119, 0.10)",
      border: "rgba(219, 39, 119, 0.22)",
    };
  }
  if (isFileDoc(doc)) {
    const f = doc as DocItemWithFile;
    const ext = getDocFileExtension(f.fileName || doc.title);
    if (isImageFileDoc(doc)) {
      return {
        Icon: FileImage,
        color: "#7C3AED",
        bg: "rgba(124, 58, 237, 0.10)",
        border: "rgba(124, 58, 237, 0.22)",
      };
    }
    if (ext === "pdf") {
      return {
        Icon: FileText,
        color: "#E11D48",
        bg: "rgba(225, 29, 72, 0.09)",
        border: "rgba(225, 29, 72, 0.22)",
      };
    }
    if (SPREADSHEET_FILE_EXTS.has(ext)) {
      return {
        Icon: FileSpreadsheet,
        color: "#059669",
        bg: "rgba(5, 150, 105, 0.10)",
        border: "rgba(5, 150, 105, 0.22)",
      };
    }
    if (DOC_FILE_EXTS.has(ext)) {
      return {
        Icon: FileText,
        color: "var(--ink-primary)",
        bg: "var(--selection-bg)",
        border: "color-mix(in srgb, var(--ink-primary) 22%, transparent)",
      };
    }
    if (CODE_FILE_EXTS.has(ext)) {
      return {
        Icon: FileCode2,
        color: "#4F46E5",
        bg: "rgba(79, 70, 229, 0.10)",
        border: "rgba(79, 70, 229, 0.22)",
      };
    }
    if (isZipFileDoc(doc)) {
      return {
        Icon: FileArchive,
        color: "#4F46E5",
        bg: "rgba(79, 70, 229, 0.10)",
        border: "rgba(79, 70, 229, 0.22)",
      };
    }
    return {
      Icon: File,
      color: "#64748B",
      bg: "rgba(100, 116, 139, 0.10)",
      border: "rgba(100, 116, 139, 0.22)",
    };
  }
  return {
    Icon: FileText,
    color: "var(--ink-primary)",
    bg: "var(--selection-bg)",
    border: "color-mix(in srgb, var(--ink-primary) 22%, transparent)",
  };
}

const MONOCHROME_CATEGORY_PALETTE = {
  dot: "var(--ink-tertiary)",
  bg: "var(--bg-elevated)",
  border: "var(--edge-hairline)",
  text: "var(--ink-secondary)",
};

function getCategoryPalette(_category: string) {
  return MONOCHROME_CATEGORY_PALETTE;
}

function ImageFileThumbnail({ doc }: { doc: DocItem }) {
  const fileDoc = doc as DocItemWithFile;
  const fileName = (fileDoc.fileName ?? "").trim() || doc.title || "图片";
  const ext = getDocFileExtension(fileName);
  const pillText = ext ? `.${ext.toUpperCase()}` : "IMG";
  const sizeText = formatPdfBytes(fileDoc.fileSizeBytes);
  const src = resolveDocAssetUrl(fileDoc.fileUrl);
  const [loaded, setLoaded] = useState(false);
  const [errored, setErrored] = useState(!src);

  useEffect(() => {
    setLoaded(false);
    setErrored(!src);
  }, [doc.id, src]);

  return (
    <div
      className="relative flex h-full w-full items-center justify-center overflow-hidden"
      style={{ background: "color-mix(in srgb, #7C3AED 6%, var(--bg-subtle))" }}
    >
      {src && !errored ? (
        <img
          src={src}
          loading="lazy"
          alt={doc.title || fileName}
          onLoad={() => setLoaded(true)}
          onError={() => setErrored(true)}
          className={cn(
            "h-full w-full object-cover transition-opacity duration-300",
            loaded ? "opacity-100" : "opacity-0",
          )}
        />
      ) : null}

      {!loaded || errored ? (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-1.5 px-4">
          <div
            className="flex h-11 w-11 items-center justify-center rounded-[12px]"
            style={{
              background: "rgba(124, 58, 237, 0.10)",
              border: "0.5px solid rgba(124, 58, 237, 0.22)",
              color: "#7C3AED",
            }}
          >
            <FileImage size={20} strokeWidth={1.65} />
          </div>
          <div
            className="max-w-full truncate text-center"
            style={{ fontSize: 10, fontWeight: 500, color: "var(--ink-secondary)" }}
          >
            {fileName}
          </div>
        </div>
      ) : null}

      <span
        className="pointer-events-none absolute right-2 bottom-2 inline-flex items-center gap-1 rounded-full px-2 py-[1.5px]"
        style={{
          background: loaded && !errored ? "rgba(15, 23, 42, 0.62)" : "var(--bg-elevated)",
          color: loaded && !errored ? "#FFFFFF" : "#7C3AED",
          border: loaded && !errored ? "0.5px solid rgba(255,255,255,0.18)" : "0.5px solid rgba(124, 58, 237, 0.22)",
          backdropFilter: "blur(6px)",
          fontSize: 9,
          fontWeight: 650,
          letterSpacing: "0.03em",
        }}
      >
        <span>{pillText}</span>
        {sizeText ? <span className="opacity-80">· {sizeText}</span> : null}
      </span>
    </div>
  );
}

function fmtTime(ts: number): string {
  const m = Math.round((Date.now() - ts) / 60000);
  if (m < 1) return "刚刚";
  if (m < 60) return `${m} 分钟前`;
  const h = Math.round(m / 60);
  return h < 24 ? `${h} 小时前` : `${Math.round(h / 24)} 天前`;
}

function resolveDocAccessBadge(
  doc: DocItem,
  me: UserProfile,
  projects: Project[],
  localNodeId: string | null,
): { isRemote: boolean; label: string; roleLabel?: "管理员" | "维护者" | "仅查看" } {
  const isRemote = isDocSharedWithMe(doc, localNodeId);
  if (!isRemote) {
    const grantCount = doc.visibility === "shared" ? (doc.grants?.length ?? 0) : 0;
    return {
      isRemote: false,
      label: grantCount > 0 ? `我的 · 已共享 ${grantCount}` : "我的",
    };
  }
  const sharer = doc.sharedByName || doc.ownerName || "好友";
  const myIds = new Set(
    [me.id, me.irohNodeId, me.name]
      .filter((v): v is string => typeof v === "string" && v.trim().length > 0)
      .flatMap((v) => {
        const trimmed = v.trim().toLowerCase();
        const normNode = normalizeNodeId(v);
        return normNode && normNode !== trimmed ? [trimmed, normNode] : [trimmed];
      }),
  );
  const grants = Array.isArray(doc.grants) ? doc.grants : [];
  const selfGrant = grants.find((g) => {
    if (g.targetKind !== "friend") return false;
    const rawTarget = (g.targetId ?? "").trim().toLowerCase();
    const normTarget = normalizeNodeId(g.targetId);
    const normName = (g.targetName ?? "").trim().toLowerCase();
    return (
      rawTarget === "me" ||
      (rawTarget.length > 0 && myIds.has(rawTarget)) ||
      (normTarget.length > 0 && myIds.has(normTarget)) ||
      (normName.length > 0 && myIds.has(normName))
    );
  });
  const projectGrant =
    !selfGrant && doc.projectId
      ? grants.find((g) => g.targetKind === "project" && g.targetId === doc.projectId)
      : undefined;
  const matched = selfGrant ?? projectGrant;
  const project = doc.projectId ? projects.find((p) => p.id === doc.projectId) : null;
  const policyBlocksWrite =
    project?.contentPolicy &&
    !(doc.kind === "sheet"
      ? project.contentPolicy.allowMemberSheetWrite
      : project.contentPolicy.allowMemberDocEdit);

  let roleLabel: "管理员" | "维护者" | "仅查看" = "仅查看";
  if (matched) {
    const norm = normalizeFileAccessLevel(matched.access);
    if (canFileAccessManage(norm)) roleLabel = "管理员";
    else if (canFileAccessWrite(norm) && !policyBlocksWrite) roleLabel = "维护者";
  } else if (doc.visibility === "shared" && (doc.projectId || doc.groupId) && !policyBlocksWrite) {
    roleLabel = "维护者";
  }

  return {
    isRemote: true,
    label: `来自 ${sharer}`,
    roleLabel,
  };
}

interface ParsedDocLine {
  text: string;
  isHeading: boolean;
  isBullet: boolean;
}

function parseDocPreviewLines(content: string, maxLines = 6): ParsedDocLine[] {
  if (!content) return [];
  const rawLines = content.split(/\r?\n/);
  const result: ParsedDocLine[] = [];
  for (const raw of rawLines) {
    const trimmed = raw.trim();
    if (!trimmed || /^```/.test(trimmed) || /^---+$/.test(trimmed)) continue;
    const headingMatch = trimmed.match(/^#{1,6}\s+(.*)$/);
    if (headingMatch) {
      const clean = headingMatch[1]!.replace(/\*\*(.*?)\*\*/g, "$1").replace(/`([^`]+)`/g, "$1").trim();
      if (clean) result.push({ text: clean, isHeading: true, isBullet: false });
    } else {
      const bulletMatch = trimmed.match(/^[-*+]\s+(?:\[[ xX]\]\s+)?(.*)$/);
      const base = bulletMatch ? bulletMatch[1]! : trimmed.replace(/^>\s+/, "");
      const clean = base.replace(/\*\*(.*?)\*\*/g, "$1").replace(/`([^`]+)`/g, "$1").trim();
      if (clean) result.push({ text: clean, isHeading: false, isBullet: Boolean(bulletMatch) });
    }
    if (result.length >= maxLines) break;
  }
  return result;
}

function parseCodePreviewLines(content: string, maxLines = 6): string[] {
  if (!content) return [];
  return content
    .split(/\r?\n/)
    .filter((l) => l.trim().length > 0)
    .slice(0, maxLines)
    .map((l) => l.replace(/\t/g, "  ").slice(0, 64));
}

function extractDesignPreviewSummary(html: string, fallbackTitle: string): {
  eyebrow: string;
  headline: string;
  subcopy: string;
  cta: string;
} {
  if (!html || !html.trim()) {
    return {
      eyebrow: "UI Canvas",
      headline: fallbackTitle || "UI 画布",
      subcopy: "响应式界面原型",
      cta: "Action",
    };
  }
  const cleanHtml = html
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<script[\s\S]*?<\/script>/gi, " ");
  const stripTags = (s: string) =>
    s
      .replace(/<[^>]+>/g, " ")
      .replace(/&nbsp;/gi, " ")
      .replace(/&amp;/gi, "&")
      .replace(/&lt;/gi, "<")
      .replace(/&gt;/gi, ">")
      .replace(/\s+/g, " ")
      .trim();

  const h1Match = /<h[1-3][^>]*>([\s\S]*?)<\/h[1-3]>/i.exec(cleanHtml);
  const pMatch = /<p[^>]*>([\s\S]*?)<\/p>/i.exec(cleanHtml);
  const btnMatch = /<(?:button|a)[^>]*>([\s\S]*?)<\/(?:button|a)>/i.exec(cleanHtml);
  const titleMatch = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(cleanHtml);

  const headline = (h1Match ? stripTags(h1Match[1] ?? "") : "") || (titleMatch ? stripTags(titleMatch[1] ?? "") : "") || fallbackTitle || "UI 画布";
  const subcopy = (pMatch ? stripTags(pMatch[1] ?? "") : "") || "可视化组件与响应式样式检查";
  const cta = (btnMatch ? stripTags(btnMatch[1] ?? "") : "") || "立即开始";
  return { eyebrow: "UI CANVAS", headline, subcopy, cta };
}

function PdfCoverThumbnail({ doc }: { doc: DocItem }) {
  const [loaded, setLoaded] = useState(false);
  const [errored, setErrored] = useState(false);
  const src = `${API_ORIGIN}/api/docs/${encodeURIComponent(doc.id)}/thumbnail`;
  const fileName = doc.pdfFileName?.trim() || `${doc.title || "未命名"}.pdf`;
  const sizeText = formatPdfBytes(doc.pdfSizeBytes);

  useEffect(() => {
    setLoaded(false);
    setErrored(false);
  }, [doc.id]);

  return (
    <div className="flex h-full w-full items-center justify-center px-3 pt-2.5 pb-0">
      <div
        className="relative h-full w-full overflow-hidden rounded-t-[10px] bg-white"
        style={{
          border: "0.5px solid rgba(15, 23, 42, 0.1)",
          borderBottom: 0,
          boxShadow: "0 2px 10px rgba(15, 23, 42, 0.08)",
        }}
      >
        {!errored ? (
          <img
            src={src}
            loading="lazy"
            alt={doc.title}
            onLoad={() => setLoaded(true)}
            onError={() => setErrored(true)}
            className={cn(
              "h-full w-full object-cover object-top transition-opacity duration-300",
              loaded ? "opacity-100" : "opacity-0",
            )}
          />
        ) : null}

        {!loaded || errored ? (
          <div className="absolute inset-0 flex flex-col justify-between bg-white px-3.5 py-3 text-[#111827]">
            <div>
              <div className="flex items-center justify-between gap-1.5">
                <span
                  className="inline-flex items-center rounded-[4px] px-1.5 py-[1px]"
                  style={{
                    background: "rgba(220, 38, 38, 0.08)",
                    color: "#C82333",
                    fontSize: 8.5,
                    fontWeight: 700,
                    letterSpacing: "0.04em",
                  }}
                >
                  PDF
                </span>
                {sizeText ? (
                  <span className="tp-tabular truncate" style={{ fontSize: 9, color: "#6B7280" }}>
                    {sizeText}
                  </span>
                ) : null}
              </div>
              <div
                className="mt-2 line-clamp-2 break-all"
                style={{ fontSize: 10.5, fontWeight: 500, color: "#1F2937", lineHeight: 1.4 }}
              >
                {fileName}
              </div>
            </div>
            <div className="flex flex-col gap-1.5 opacity-40">
              <div className="h-[2.5px] w-full rounded-full bg-[#CBD5E1]" />
              <div className="h-[2.5px] w-2/3 rounded-full bg-[#CBD5E1]" />
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
}

function DocThumbnail({ doc }: { doc: DocItem }) {
  if (doc.kind === "sheet") {
    const sheet = doc.sheets?.[0];
    const sourceRows = sheet?.rows ?? [];
    const hasAnyCell = sourceRows.some((r) => r.some((c) => (c?.raw ?? "").trim().length > 0));
    const fallbackHeaders = ["A", "B", "C", "D"];

    return (
      <div className="flex h-full w-full flex-col px-3 pt-3">
        <div
          className="flex h-full w-full flex-col overflow-hidden rounded-t-[10px]"
          style={{
            background: "var(--bg-elevated)",
            border: "0.5px solid var(--edge-hairline)",
            borderBottom: 0,
            boxShadow: "var(--shadow-xs)",
          }}
        >
          <div className="grid h-full grid-cols-4 grid-rows-4">
            {[0, 1, 2, 3].map((rIdx) =>
              [0, 1, 2, 3].map((cIdx) => {
                const cell = sourceRows[rIdx]?.[cIdx];
                const val = (cell?.raw ?? "").trim();
                const isHeader = rIdx === 0;
                const display = val || (!hasAnyCell && isHeader ? fallbackHeaders[cIdx]! : "");
                return (
                  <div
                    key={`${rIdx}-${cIdx}`}
                    className={cn(
                      "tp-tabular flex items-center truncate px-2",
                      cell?.align === "right" && "justify-end",
                      cell?.align === "center" && "justify-center",
                    )}
                    style={{
                      fontSize: 9.5,
                      fontWeight: isHeader || cell?.bold ? 600 : 450,
                      color: isHeader ? "var(--ink-primary)" : val ? "var(--ink-secondary)" : "var(--ink-muted)",
                      background: isHeader ? "var(--bg-subtle)" : "transparent",
                      borderRight: cIdx < 3 ? "0.5px solid var(--edge-hairline)" : undefined,
                      borderBottom: rIdx < 3 ? "0.5px solid var(--edge-hairline)" : undefined,
                    }}
                  >
                    <span className="truncate">{display}</span>
                  </div>
                );
              }),
            )}
          </div>
        </div>
      </div>
    );
  }

  if (doc.kind === "slide") {
    const firstSlide = doc.slides?.[0];
    const parsedLines = parseDocPreviewLines(doc.content, 4);
    const slideTitle = firstSlide?.title?.trim() || parsedLines[0]?.text || doc.title;
    const bullets =
      firstSlide?.bullets?.filter((b) => b.trim().length > 0).slice(0, 3) ??
      parsedLines.slice(1, 4).map((l) => l.text);
    const slideCount = doc.slides?.length ?? 0;

    return (
      <div className="flex h-full w-full items-center justify-center p-3">
        <div
          className="flex h-full w-full flex-col justify-between rounded-[10px] px-3.5 py-2.5"
          style={{
            background: "var(--bg-elevated)",
            border: "0.5px solid var(--edge-hairline)",
            boxShadow: "var(--shadow-xs)",
          }}
        >
          <div className="min-w-0">
            <div className="flex items-center justify-between gap-2">
              <div className="truncate" style={{ fontSize: 11, fontWeight: 600, color: "var(--ink-primary)" }}>
                {slideTitle}
              </div>
              {slideCount > 0 ? (
                <span className="tp-tabular shrink-0" style={{ fontSize: 9.5, color: "var(--ink-muted)" }}>
                  1/{slideCount}
                </span>
              ) : null}
            </div>
            {firstSlide?.subtitle ? (
              <div className="mt-0.5 truncate" style={{ fontSize: 9.5, color: "var(--ink-tertiary)" }}>
                {firstSlide.subtitle}
              </div>
            ) : null}
            <div className="mt-2 flex flex-col gap-1">
              {bullets.length > 0 ? (
                bullets.map((b, idx) => (
                  <div key={idx} className="flex items-center gap-1.5 truncate" style={{ fontSize: 10, color: "var(--ink-secondary)" }}>
                    <span className="h-1 w-1 shrink-0 rounded-full" style={{ background: "var(--ink-tertiary)" }} />
                    <span className="truncate">{b}</span>
                  </div>
                ))
              ) : (
                <div style={{ fontSize: 10, color: "var(--ink-muted)" }}>点击编辑演示文稿页面</div>
              )}
            </div>
          </div>
          <div className="h-[2px] w-8 rounded-full" style={{ background: "var(--edge-strong)" }} />
        </div>
      </div>
    );
  }

  if (doc.kind === "design") {
    const summary = extractDesignPreviewSummary(doc.content, doc.title);
    return (
      <div className="flex h-full w-full flex-col px-3 pt-3">
        <div
          className="flex h-full w-full flex-col overflow-hidden rounded-t-[10px]"
          style={{
            background: "var(--bg-elevated)",
            border: "0.5px solid var(--edge-hairline)",
            borderBottom: 0,
            boxShadow: "var(--shadow-xs)",
          }}
        >
          {/* Mini browser chrome */}
          <div
            className="flex h-5 shrink-0 items-center justify-between px-2.5"
            style={{ background: "var(--bg-subtle)", borderBottom: "0.5px solid var(--edge-hairline)" }}
          >
            <div className="flex items-center gap-1">
              <span className="h-1.5 w-1.5 rounded-full bg-[#FF5F56]/75" />
              <span className="h-1.5 w-1.5 rounded-full bg-[#FFBD2E]/75" />
              <span className="h-1.5 w-1.5 rounded-full bg-[#27C93F]/75" />
            </div>
            <span className="font-mono-code truncate text-[8px]" style={{ color: "var(--ink-muted)" }}>
              1440px
            </span>
          </div>
          {/* Mini UI wireframe hero */}
          <div className="flex flex-1 flex-col items-center justify-center gap-1.5 px-3 py-2 text-center">
            <span
              className="rounded-full px-1.5 py-[1px] text-[7.5px] font-semibold tracking-wider uppercase"
              style={{ background: "var(--bg-subtle)", color: "var(--ink-tertiary)" }}
            >
              {summary.eyebrow}
            </span>
            <div
              className="line-clamp-2 w-full text-[10.5px] font-semibold leading-tight"
              style={{ color: "var(--ink-primary)" }}
            >
              {summary.headline}
            </div>
            <div
              className="line-clamp-1 w-full text-[8.5px]"
              style={{ color: "var(--ink-tertiary)" }}
            >
              {summary.subcopy}
            </div>
            <span
              className="mt-0.5 inline-block max-w-[100px] truncate rounded-[5px] px-2 py-0.5 text-[8px] font-medium text-[var(--accent-ink)]"
              style={{ background: "var(--accent)" }}
            >
              {summary.cta}
            </span>
          </div>
        </div>
      </div>
    );
  }

  if (doc.kind === "board") {
    const nodes = (doc.boardNodes ?? []).slice(0, 4);
    const parsedFallback = parseDocPreviewLines(doc.content, 3);
    const items =
      nodes.length > 0
        ? nodes.map((n) => ({ id: n.id, label: n.label, sub: n.sublabel, pill: n.kind === "pill" }))
        : parsedFallback.length > 0
          ? parsedFallback.map((l, idx) => ({ id: String(idx), label: l.text, sub: undefined, pill: idx === 0 }))
          : [
              { id: "n1", label: doc.title || "核心节点", sub: "流程起点", pill: true },
              { id: "n2", label: "协同模块", sub: undefined, pill: false },
              { id: "n3", label: "输出产物", sub: undefined, pill: false },
            ];

    return (
      <div
        className="relative flex h-full w-full flex-col justify-center gap-2 p-3.5"
        style={{
          backgroundImage: "radial-gradient(var(--edge-strong) 0.75px, transparent 0.75px)",
          backgroundSize: "10px 10px",
        }}
      >
        <div className="flex flex-wrap items-center gap-1.5">
          {items.map((node, idx) => (
            <div key={node.id} className="flex items-center gap-1.5 max-w-full">
              <div
                className={cn("max-w-[132px] truncate px-2.5 py-1.5", node.pill ? "rounded-full" : "rounded-[8px]")}
                style={{
                  background: "var(--bg-elevated)",
                  border: "0.5px solid var(--edge-strong)",
                  boxShadow: "var(--shadow-xs)",
                }}
              >
                <div className="truncate" style={{ fontSize: 10, fontWeight: 550, color: "var(--ink-primary)" }}>
                  {node.label}
                </div>
                {node.sub ? (
                  <div className="truncate" style={{ fontSize: 9, color: "var(--ink-tertiary)" }}>
                    {node.sub}
                  </div>
                ) : null}
              </div>
              {idx < items.length - 1 ? (
                <span className="h-[1px] w-2.5 shrink-0" style={{ background: "var(--edge-strong)" }} />
              ) : null}
            </div>
          ))}
        </div>
      </div>
    );
  }

  if (doc.kind === "pdf") {
    return <PdfCoverThumbnail doc={doc} />;
  }

  if (isFileDoc(doc)) {
    if (isImageFileDoc(doc)) {
      return <ImageFileThumbnail doc={doc} />;
    }
    const fileDoc = doc as DocItemWithFile;
    const isZip = isZipFileDoc(doc);
    const fileName = (fileDoc.fileName ?? "").trim() || doc.title || "未命名文件";
    const ext = getDocFileExtension(fileName);
    const pillText = isZip ? ".ZIP" : ext ? `.${ext.toUpperCase()}` : "FILE";
    const sizeText = formatPdfBytes(fileDoc.fileSizeBytes);
    const visual = getFileTypeVisual(doc);
    const ThumbIcon = visual.Icon;

    return (
      <div className="flex h-full w-full items-center justify-center px-3 pt-2.5 pb-0">
        <div
          className="relative flex h-full w-full flex-col justify-between overflow-hidden rounded-t-[10px] px-3.5 py-3"
          style={{
            background: "var(--bg-elevated)",
            border: "0.5px solid var(--edge-hairline)",
            borderBottom: 0,
            boxShadow: "var(--shadow-xs)",
          }}
        >
          <div className="flex items-center justify-between gap-1.5">
            <span
              className="inline-flex items-center rounded-[4px] px-1.5 py-[1px]"
              style={{
                background: visual.bg,
                color: visual.color,
                fontSize: 8.5,
                fontWeight: 700,
                letterSpacing: "0.04em",
              }}
            >
              {pillText}
            </span>
            {sizeText ? (
              <span className="tp-tabular truncate" style={{ fontSize: 9, color: "var(--ink-muted)" }}>
                {sizeText}
              </span>
            ) : null}
          </div>

          <div className="my-1 flex items-center justify-center">
            <div
              className="flex h-11 w-11 items-center justify-center rounded-[12px]"
              style={{
                background: visual.bg,
                border: `0.5px solid ${visual.border}`,
                color: visual.color,
              }}
            >
              <ThumbIcon size={20} strokeWidth={1.65} />
            </div>
          </div>

          <div
            className="truncate text-center"
            style={{ fontSize: 10, fontWeight: 500, color: "var(--ink-secondary)" }}
            title={fileName}
          >
            {fileName}
          </div>
        </div>
      </div>
    );
  }

  if (doc.kind === "pdf_template") {
    const tpl = parsePdfTemplateData(doc.content, doc.title);
    const { grandTotal } = computePdfTotals(tpl);
    return (
      <div className="flex h-full w-full items-center justify-center px-6 pt-3 pb-2">
        <div
          className="flex h-full w-full max-w-[110px] flex-col justify-between rounded-[6px] bg-white px-2.5 py-2 text-[#111827]"
          style={{
            border: "0.5px solid rgba(15,23,42,0.12)",
            boxShadow: "0 4px 12px rgba(15,23,42,0.08)",
          }}
        >
          <div>
            <div className="flex items-center justify-between gap-1 pb-1" style={{ borderBottom: "1px solid #111827" }}>
              <span className="truncate" style={{ fontSize: 8.5, fontWeight: 700 }}>
                {tpl.docTitle}
              </span>
              <span className="tp-tabular shrink-0" style={{ fontSize: 6.5, color: "#6B7280" }}>
                A4
              </span>
            </div>
            <div className="tp-tabular mt-1 truncate" style={{ fontSize: 7, color: "#6B7280" }}>
              {tpl.docNo}
            </div>
            <div className="mt-1.5 flex flex-col gap-1">
              {tpl.items.slice(0, 2).map((it) => (
                <div key={it.id} className="flex items-center justify-between gap-1" style={{ fontSize: 7.5 }}>
                  <span className="truncate text-[#374151]">{it.name}</span>
                </div>
              ))}
            </div>
          </div>
          {tpl.preset !== "weekly_report" ? (
            <div
              className="tp-tabular flex items-center justify-between pt-1"
              style={{ borderTop: "0.5px solid #E5E7EB", fontSize: 7.5, fontWeight: 700 }}
            >
              <span style={{ color: "#6B7280", fontWeight: 500 }}>合计</span>
              <span>{formatMoney(grandTotal, tpl.currency)}</span>
            </div>
          ) : (
            <div className="h-[2px] w-8 rounded-full" style={{ background: "#D1D5DB" }} />
          )}
        </div>
      </div>
    );
  }

  if (doc.kind === "media") {
    const sb = parseMediaStoryboard(doc.content, doc.title);
    const totalSec = sb.scenes.reduce((acc, s) => acc + (Number(s.durationSec) || 0), 0);
    return (
      <div className="flex h-full w-full flex-col justify-between p-3">
        <div className="grid flex-1 grid-cols-3 gap-1.5">
          {sb.scenes.slice(0, 3).map((sc, idx) => (
            <div
              key={sc.id}
              className="flex flex-col justify-between rounded-[7px] p-1.5"
              style={{
                background: "var(--bg-elevated)",
                border: "0.5px solid var(--edge-hairline)",
                boxShadow: "var(--shadow-xs)",
              }}
            >
              <span className="tp-tabular" style={{ fontSize: 8.5, color: "var(--ink-muted)" }}>
                0{idx + 1}
              </span>
              <span className="line-clamp-2" style={{ fontSize: 8.5, fontWeight: 500, color: "var(--ink-secondary)", lineHeight: 1.25 }}>
                {sc.title}
              </span>
            </div>
          ))}
        </div>
        <div className="mt-2 flex items-center justify-between text-[9.5px]" style={{ color: "var(--ink-tertiary)" }}>
          <span className="tp-tabular">{sb.aspectRatio} · {sb.scenes.length} 镜头</span>
          <span className="tp-tabular">{totalSec}s</span>
        </div>
      </div>
    );
  }

  if (doc.kind === "code") {
    const codeLines = parseCodePreviewLines(doc.content, 6);
    return (
      <div className="flex h-full w-full flex-col px-3 pt-3">
        <div
          className="relative flex h-full w-full flex-col overflow-hidden rounded-t-[10px] px-3 pt-2.5 pb-2"
          style={{
            background: "var(--bg-elevated)",
            border: "0.5px solid var(--edge-hairline)",
            borderBottom: 0,
            boxShadow: "var(--shadow-xs)",
          }}
        >
          {codeLines.length > 0 ? (
            <div className="flex flex-col gap-[3px]">
              {codeLines.map((line, idx) => (
                <div key={idx} className="font-mono-code flex items-baseline gap-2 truncate" style={{ lineHeight: 1.35 }}>
                  <span className="tp-tabular w-3 shrink-0 text-right select-none" style={{ fontSize: 9, color: "var(--ink-muted)" }}>
                    {idx + 1}
                  </span>
                  <span
                    className="truncate"
                    style={{
                      fontSize: idx === 0 ? 11 : 10.5,
                      fontWeight: idx === 0 ? 550 : 400,
                      color: idx === 0 ? "var(--ink-primary)" : "var(--ink-secondary)",
                    }}
                  >
                    {line}
                  </span>
                </div>
              ))}
            </div>
          ) : (
            <div className="flex h-full flex-col justify-center gap-1.5">
              <div className="font-mono-code" style={{ fontSize: 10.5, color: "var(--ink-muted)" }}>
                // 空白代码文件
              </div>
              <div className="h-1.5 w-2/3 rounded-full" style={{ background: "var(--bg-subtle)" }} />
              <div className="h-1.5 w-1/2 rounded-full" style={{ background: "var(--bg-subtle)" }} />
            </div>
          )}
          <div
            className="pointer-events-none absolute inset-x-0 bottom-0 h-7"
            style={{ background: "linear-gradient(to bottom, transparent, var(--bg-elevated))" }}
          />
        </div>
      </div>
    );
  }

  // Default: "doc"
  const lines = parseDocPreviewLines(doc.content, 6);
  return (
    <div className="flex h-full w-full flex-col px-3 pt-3">
      <div
        className="relative flex h-full w-full flex-col overflow-hidden rounded-t-[10px] px-3.5 pt-3 pb-2"
        style={{
          background: "var(--bg-elevated)",
          border: "0.5px solid var(--edge-hairline)",
          borderBottom: 0,
          boxShadow: "var(--shadow-xs)",
        }}
      >
        {lines.length > 0 ? (
          <div className="flex flex-col gap-[3.5px]">
            {lines.map((line, idx) => (
              <div
                key={idx}
                className="flex items-center gap-1.5 truncate"
                style={{
                  fontSize: line.isHeading ? 11 : 10.5,
                  fontWeight: line.isHeading ? 600 : 430,
                  color: line.isHeading ? "var(--ink-primary)" : "var(--ink-secondary)",
                  lineHeight: 1.4,
                }}
              >
                {line.isBullet ? (
                  <span className="h-1 w-1 shrink-0 rounded-full" style={{ background: "var(--ink-tertiary)" }} />
                ) : null}
                <span className="truncate">{line.text}</span>
              </div>
            ))}
          </div>
        ) : (
          <div className="flex h-full flex-col justify-center gap-2">
            <div style={{ fontSize: 10.5, color: "var(--ink-muted)" }}>空白文档 · 点击开始撰写</div>
            <div className="h-1.5 w-3/4 rounded-full" style={{ background: "var(--bg-subtle)" }} />
            <div className="h-1.5 w-1/2 rounded-full" style={{ background: "var(--bg-subtle)" }} />
          </div>
        )}
        <div
          className="pointer-events-none absolute inset-x-0 bottom-0 h-7"
          style={{ background: "linear-gradient(to bottom, transparent, var(--bg-elevated))" }}
        />
      </div>
    </div>
  );
}

function DocFolderThumbnail({
  childDocs,
  isDropTarget,
}: {
  childDocs: DocItem[];
  isDropTarget?: boolean;
}) {
  const previewChildren = childDocs.slice(0, 4);
  const count = childDocs.length;

  return (
    <div className="flex h-full w-full flex-col px-3 pt-2.5 pb-2">
      {/* Clean cool-white / silver folder tab */}
      <div
        className="ml-1.5 h-[9px] w-[54px] shrink-0 rounded-t-[6px] transition-colors"
        style={{
          background: isDropTarget
            ? "color-mix(in srgb, var(--ink-primary) 20%, transparent)"
            : "var(--bg-subtle)",
          border: isDropTarget
            ? "0.5px solid color-mix(in srgb, var(--ink-primary) 48%, transparent)"
            : "0.5px solid var(--edge-hairline)",
          borderBottom: 0,
        }}
      />
      {/* Clean cool-white / alabaster folder body */}
      <div
        className="relative flex flex-1 flex-col justify-center overflow-hidden rounded-[10px] rounded-tl-[4px] p-2 transition-colors"
        style={{
          background: isDropTarget
            ? "color-mix(in srgb, var(--selection-bg) 70%, var(--bg-elevated))"
            : "var(--bg-elevated)",
          border: isDropTarget
            ? "1px solid color-mix(in srgb, var(--ink-primary) 55%, transparent)"
            : "0.5px solid var(--edge-hairline)",
          boxShadow: "0 1px 2px rgba(15, 23, 42, 0.04)",
        }}
      >
        {previewChildren.length > 0 ? (
          <div className="grid h-full w-full grid-cols-2 grid-rows-2 gap-1.5">
            {previewChildren.map((child) => {
              const visual = getFileTypeVisual(child);
              const ChildIcon = visual.Icon;
              return (
                <div
                  key={child.id}
                  className="flex min-w-0 items-center gap-1.5 rounded-[7px] px-1.5 py-1"
                  style={{
                    background: "var(--bg-subtle)",
                    border: "0.5px solid var(--edge-hairline)",
                  }}
                >
                  <ChildIcon
                    size={11.5}
                    strokeWidth={1.85}
                    className="shrink-0"
                    style={{ color: visual.color }}
                  />
                  <span
                    className="truncate"
                    style={{ fontSize: 9.5, fontWeight: 520, color: "var(--ink-primary)" }}
                  >
                    {child.title}
                  </span>
                </div>
              );
            })}
          </div>
        ) : (
          <div className="flex flex-col items-center justify-center gap-1.5 py-2">
            <div
              className="flex h-9 w-9 items-center justify-center rounded-[10px]"
              style={{
                background: isDropTarget ? "var(--selection-bg)" : "var(--bg-subtle)",
                color: isDropTarget ? "var(--ink-primary)" : "var(--ink-secondary)",
              }}
            >
              {isDropTarget ? <FolderOpen size={18} strokeWidth={1.7} /> : <Folder size={18} strokeWidth={1.7} />}
            </div>
            <span style={{ fontSize: 10, color: isDropTarget ? "var(--ink-primary)" : "var(--ink-muted)" }}>
              {isDropTarget ? "松开移入此文件夹" : "空文件夹"}
            </span>
          </div>
        )}

        {isDropTarget && previewChildren.length > 0 ? (
          <div
            className="pointer-events-none absolute inset-0 flex items-center justify-center"
            style={{
              background: "var(--selection-bg)",
              backdropFilter: "blur(1px)",
            }}
          >
            <span
              className="rounded-full px-2.5 py-1 text-[10.5px] font-medium text-[var(--accent-ink)] shadow-sm"
              style={{ background: "var(--accent)" }}
            >
              松开移入此文件夹
            </span>
          </div>
        ) : null}

        <span
          className="tp-tabular pointer-events-none absolute right-2 bottom-1.5 rounded-full px-1.5 py-[1px]"
          style={{
            background: "var(--bg-subtle)",
            border: "0.5px solid var(--edge-hairline)",
            fontSize: 9.5,
            fontWeight: 550,
            color: "var(--ink-secondary)",
          }}
        >
          {count > 0 ? `${count} 项` : "空"}
        </span>
      </div>
    </div>
  );
}

function FolderThumbnail({ folder }: { folder: MountedFolder }) {
  const segments = folder.rootPath.split("/").filter(Boolean);
  const parentPath = segments.length > 1 ? `/${segments.slice(0, -1).join("/")}` : "/";
  const leafDir = segments[segments.length - 1] ?? folder.name;
  const depth = segments.length;
  return (
    <div className="flex h-full w-full flex-col px-3 pt-3">
      <div
        className="flex h-full w-full flex-col justify-between overflow-hidden rounded-t-[10px] px-3.5 py-3"
        style={{
          background: "var(--bg-elevated)",
          border: "0.5px solid var(--edge-hairline)",
          borderBottom: 0,
          boxShadow: "var(--shadow-xs)",
        }}
      >
        <div className="flex items-center gap-2">
          <FolderGit2 size={15} strokeWidth={1.6} style={{ color: "var(--ink-primary)" }} />
          <span className="font-mono-code truncate" style={{ fontSize: 11, fontWeight: 600, color: "var(--ink-primary)" }}>
            {leafDir}/
          </span>
        </div>
        <div className="flex flex-col gap-1">
          <div
            className="font-mono-code truncate rounded-[6px] px-2 py-1"
            style={{ fontSize: 9.5, color: "var(--ink-secondary)", background: "var(--bg-subtle)" }}
            title={folder.rootPath}
          >
            {parentPath}
          </div>
          <div className="flex items-center justify-between gap-2 text-[9.5px]" style={{ color: "var(--ink-tertiary)" }}>
            <span className="tp-tabular">本地挂载 · {depth} 级路径</span>
            <span>点击进入 IDE</span>
          </div>
        </div>
      </div>
    </div>
  );
}

export function DocsCardWall({
  navFilter = { kind: "all" },
  initialFolderId = null,
  requestedFolderId,
  onClearRequestedFolderId,
  onFolderChange,
  onOpenDoc,
  onOpenFolder,
}: {
  navFilter?: DocsNavFilter;
  initialFolderId?: string | null;
  requestedFolderId?: string | null;
  onClearRequestedFolderId?: () => void;
  onFolderChange?: (folderId: string | null) => void;
  onOpenDoc: (doc: DocItem) => void;
  onOpenFolder: (folder: MountedFolder) => void;
}) {
  const { snapshot, refreshSnapshot, openLocalFileInWorkspace } = useAppState();
  /** Mounted folder (any depth) or archive being browsed inside the unified file list; null = hosted docs. */
  const [browseLoc, setBrowseLoc] = useState<Exclude<FileLocation, { kind: "docs" }> | null>(null);
  const navigateTo = (loc: FileLocation) => {
    if (loc.kind === "docs") {
      setBrowseLoc(null);
      setCurrentFolderId(loc.folderId);
      return;
    }
    setBrowseLoc(loc);
  };
  const deliverToAi = useFileAiDelivery();
  const [query, setQuery] = useState("");
  const [currentFolderId, setCurrentFolderId] = useState<string | null>(
    requestedFolderId ?? initialFolderId ?? null,
  );
  const [creatingFolder, setCreatingFolder] = useState(false);
  const [createMenuOpen, setCreateMenuOpen] = useState(false);
  const [experimentalMenuOpen, setExperimentalMenuOpen] = useState(false);
  const createMenuRef = useRef<HTMLDivElement | null>(null);
  const [mountModal, setMountModal] = useState(false);
  const [mountName, setMountName] = useState("");
  const [mountPath, setMountPath] = useState("");
  const [mountError, setMountError] = useState<string | null>(null);
  const [mounting, setMounting] = useState(false);
  const [wallError, setWallError] = useState<string | null>(null);
  const [confirmTarget, setConfirmTarget] = useState<{ kind: "doc" | "folder"; id: string } | null>(null);
  const [uploadingFile, setUploadingFile] = useState(false);
  const [draggingExternalFile, setDraggingExternalFile] = useState(false);
  const [selectedCategory, setSelectedCategory] = useState<string | null>(null);
  const [addingCategory, setAddingCategory] = useState(false);
  const [newCategoryName, setNewCategoryName] = useState("");
  const [savingCategory, setSavingCategory] = useState(false);
  const [categoryMenuDocId, setCategoryMenuDocId] = useState<string | null>(null);
  const [popoverNewCategory, setPopoverNewCategory] = useState("");
  const [assigningDocId, setAssigningDocId] = useState<string | null>(null);
  // Inline rename state
  const [renamingDocId, setRenamingDocId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  const [savingRename, setSavingRename] = useState(false);
  // Multi-select & batch operations state
  const [multiSelectMode, setMultiSelectMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [lastSelectedDocId, setLastSelectedDocId] = useState<string | null>(null);
  const [batchCategoryMenuOpen, setBatchCategoryMenuOpen] = useState(false);
  const [batchFolderMenuOpen, setBatchFolderMenuOpen] = useState(false);
  const [batchConfirmDelete, setBatchConfirmDelete] = useState(false);
  const [batchBusy, setBatchBusy] = useState(false);
  // Drag-to-category & drag-to-folder state
  const [draggingDocIds, setDraggingDocIds] = useState<string[] | null>(null);
  const [dragOverCategory, setDragOverCategory] = useState<string | null>(null);
  const [dragOverFolderId, setDragOverFolderId] = useState<string | null>(null);
  // Brief toast feedback
  const [wallToast, setWallToast] = useState<string | null>(null);
  const [copiedDocId, setCopiedDocId] = useState<string | null>(null);
  const [forwardTarget, setForwardTarget] = useState<ForwardMessageTarget | null>(null);
  // Track 9 file center: dense list (default) / grid, sort, version drawer, batch dialogs, upload queue
  const [viewMode, setViewMode] = useState<ViewMode>(() =>
    readViewMode(typeof window !== "undefined" ? window.localStorage : null),
  );
  const [sortSpec, setSortSpec] = useState<SortSpec>({ key: "updatedAt", dir: "desc" });
  const [versionDocId, setVersionDocId] = useState<string | null>(null);
  const [renameReviewOpen, setRenameReviewOpen] = useState(false);
  const [batchShareOpen, setBatchShareOpen] = useState(false);
  const [uploadItems, setUploadItems] = useState<UploadItem[]>([]);
  const uploadQueueRef = useRef<UploadQueue<File> | null>(null);
  const ftsSearch = useDocSearch(query);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const dragDepthRef = useRef(0);
  const toastTimerRef = useRef<number | null>(null);

  const showToast = (msg: string) => {
    setWallToast(msg);
    if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => {
      toastTimerRef.current = null;
      setWallToast((curr) => (curr === msg ? null : curr));
    }, 2600);
  };

  const handleQuickCopyDoc = async (doc: DocItem) => {
    const res = await copyItemsToSystemClipboard({
      docIds: [doc.id],
      fallbackText: doc.content || doc.title,
    });
    if (res.ok) {
      setCopiedDocId(doc.id);
      showToast("已复制 1 个文件，可直接 ⌘V 粘贴");
      window.setTimeout(() => {
        setCopiedDocId((cur) => (cur === doc.id ? null : cur));
      }, 1600);
    } else {
      setWallError(res.error || "复制失败");
    }
  };

  const handleQuickForwardDoc = (doc: DocItem) => {
    const preview = (doc.content || "").trim();
    setForwardTarget({
      title: doc.title || "未命名文档",
      text: preview ? `# ${doc.title || "未命名文档"}\n\n${preview.slice(0, 2000)}` : doc.title || "未命名文档",
    });
  };

  const handleQuickExportPdf = (doc: DocItem) => {
    const url = getDocExportUrl(doc.id, "pdf");
    const a = document.createElement("a");
    a.href = url;
    a.download = `${(doc.title || "document").trim()}.pdf`;
    a.target = "_blank";
    a.rel = "noopener noreferrer";
    a.click();
    showToast("正在导出 PDF…");
  };

  const handleBatchCopy = async () => {
    const ids = Array.from(selectedIds);
    if (ids.length === 0) return;
    setBatchBusy(true);
    try {
      const selectedDocs = docs.filter((d) => selectedIds.has(d.id));
      const res = await copyItemsToSystemClipboard({
        docIds: ids,
        fallbackText: selectedDocs.map((d) => d.title).join("\n"),
      });
      if (res.ok) {
        const count = res.count || ids.length;
        showToast(`已复制 ${count} 个文件，可直接 ⌘V 粘贴`);
      } else {
        setWallError(res.error || "批量复制失败");
      }
    } finally {
      setBatchBusy(false);
    }
  };

  const handleBatchForward = () => {
    const selectedDocs = docs.filter((d) => selectedIds.has(d.id));
    if (selectedDocs.length === 0) return;
    const summary = selectedDocs
      .map((d, idx) => `${idx + 1}. ${d.title || "未命名文档"}`)
      .join("\n");
    setForwardTarget({
      title: `已选 ${selectedDocs.length} 个文档`,
      text: `转发 ${selectedDocs.length} 个文档：\n${summary}`,
    });
  };

  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
    };
  }, []);
  const localNodeId =
    snapshot.me.irohNodeId ?? (snapshot.me as typeof snapshot.me & { nodeId?: string | null }).nodeId ?? null;

  type DocWithCategory = DocItem & { category?: string | null };
  type SnapshotWithDocCategories = typeof snapshot & { docCategories?: string[] };

  const customCategories = useMemo(() => {
    const saved = Array.isArray((snapshot as SnapshotWithDocCategories).docCategories)
      ? ((snapshot as SnapshotWithDocCategories).docCategories ?? [])
      : [];
    const seen = new Set<string>();
    const list: string[] = [];
    for (const raw of saved) {
      const name = typeof raw === "string" ? raw.trim() : "";
      if (name && !seen.has(name)) {
        seen.add(name);
        list.push(name);
      }
    }
    for (const d of snapshot.docs) {
      const name = ((d as DocWithCategory).category ?? "").trim();
      if (name && !seen.has(name)) {
        seen.add(name);
        list.push(name);
      }
    }
    return list;
  }, [snapshot]);

  useEffect(() => {
    if (!categoryMenuDocId) return;
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest("[data-doc-category-popover]")) return;
      setCategoryMenuDocId(null);
      setPopoverNewCategory("");
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setCategoryMenuDocId(null);
        setPopoverNewCategory("");
      }
    };
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [categoryMenuDocId]);

  const handleAddCategory = async () => {
    const trimmed = newCategoryName.trim();
    if (!trimmed || savingCategory) return;
    setSavingCategory(true);
    setWallError(null);
    try {
      const res = await desktopApi.addDocCategory(trimmed);
      if (res === null) {
        setWallError("新建类别失败，请检查本机服务连接");
        return;
      }
      setNewCategoryName("");
      setAddingCategory(false);
      await refreshSnapshot();
    } finally {
      setSavingCategory(false);
    }
  };

  const handleDeleteCategory = async (name: string) => {
    setWallError(null);
    const res = await desktopApi.deleteDocCategory(name);
    if (res === null) {
      setWallError(`删除类别「${name}」失败，请稍后重试`);
      return;
    }
    if (selectedCategory === name) {
      setSelectedCategory(null);
    }
    await refreshSnapshot();
  };

  const handleAssignDocCategory = async (docId: string, category: string | null) => {
    if (assigningDocId === docId) return;
    setAssigningDocId(docId);
    setWallError(null);
    try {
      const ok = await desktopApi.updateDoc(docId, { category });
      if (!ok) {
        setWallError("更新文档分类失败，请稍后重试");
        return;
      }
      setCategoryMenuDocId(null);
      setPopoverNewCategory("");
      await refreshSnapshot();
    } finally {
      setAssigningDocId(null);
    }
  };

  const handleCreateAndAssignCategory = async (docId: string) => {
    const trimmed = popoverNewCategory.trim();
    if (!trimmed || assigningDocId === docId) return;
    setAssigningDocId(docId);
    setWallError(null);
    try {
      await desktopApi.addDocCategory(trimmed);
      const ok = await desktopApi.updateDoc(docId, { category: trimmed });
      if (!ok) {
        setWallError("归类文档失败，请稍后重试");
        return;
      }
      setCategoryMenuDocId(null);
      setPopoverNewCategory("");
      await refreshSnapshot();
    } finally {
      setAssigningDocId(null);
    }
  };

  useEffect(() => {
    if (!createMenuOpen) {
      setExperimentalMenuOpen(false);
      return;
    }
    const onPointerDown = (e: PointerEvent) => {
      if (createMenuRef.current?.contains(e.target as Node | null)) return;
      setCreateMenuOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setCreateMenuOpen(false);
    };
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [createMenuOpen]);

  const activeProject =
    navFilter.kind === "project"
      ? snapshot.projects.find((p) => p.id === navFilter.projectId) ?? null
      : null;

  // Sync external folder navigation request (e.g. clicking a folder pill in chat)
  useEffect(() => {
    if (!requestedFolderId) return;
    const match = snapshot.docs.find((d) => d.id === requestedFolderId && isFolderDoc(d));
    if (match) {
      setCurrentFolderId(match.id);
      setSelectedCategory(null);
    }
    onClearRequestedFolderId?.();
  }, [requestedFolderId, snapshot.docs, onClearRequestedFolderId]);

  // Reset folder navigation when switching top-level navFilter (skip initial mount)
  const navFilterKey =
    navFilter.kind === "project" ? `project:${navFilter.projectId}` : navFilter.kind;
  const prevNavFilterKeyRef = useRef(navFilterKey);
  useEffect(() => {
    if (prevNavFilterKeyRef.current !== navFilterKey) {
      prevNavFilterKeyRef.current = navFilterKey;
      setCurrentFolderId(null);
      setBrowseLoc(null);
    }
  }, [navFilterKey]);

  // Notify parent workspace of active folder changes
  useEffect(() => {
    onFolderChange?.(currentFolderId);
  }, [currentFolderId, onFolderChange]);

  const docById = useMemo(
    () => new Map(snapshot.docs.map((d) => [d.id, d])),
    [snapshot.docs],
  );

  // If current folder was deleted externally, step back to root
  useEffect(() => {
    if (currentFolderId && !docById.has(currentFolderId)) {
      setCurrentFolderId(null);
    }
  }, [currentFolderId, docById]);

  const normalizeParentId = (doc: DocItem): string | null => {
    const pid = doc.parentId?.trim();
    if (!pid || pid === doc.id) return null;
    const parent = docById.get(pid);
    if (!parent || !isFolderDoc(parent)) return null;
    return pid;
  };

  const q = query.trim().toLowerCase();
  const scopeDocs = useMemo(
    () => snapshot.docs.filter((d) => isDocVisibleInCategory(d, navCategory(navFilter), localNodeId)),
    [snapshot.docs, navFilter, localNodeId],
  );

  const childrenByParentId = useMemo(() => {
    const map = new Map<string | null, DocItem[]>();
    for (const d of scopeDocs) {
      const pid = normalizeParentId(d);
      const list = map.get(pid);
      if (list) list.push(d);
      else map.set(pid, [d]);
    }
    for (const list of map.values()) {
      list.sort((a, b) => {
        const af = isFolderDoc(a) ? 0 : 1;
        const bf = isFolderDoc(b) ? 0 : 1;
        if (af !== bf) return af - bf;
        return b.updatedAt - a.updatedAt;
      });
    }
    return map;
  }, [scopeDocs, docById]);

  const breadcrumbChain = useMemo(() => {
    const chain: DocItem[] = [];
    const visited = new Set<string>();
    let cursor = currentFolderId;
    while (cursor && !visited.has(cursor)) {
      visited.add(cursor);
      const folder = docById.get(cursor);
      if (!folder || !isFolderDoc(folder)) break;
      chain.unshift(folder);
      cursor = normalizeParentId(folder);
    }
    return chain;
  }, [currentFolderId, docById]);

  const getFolderPathLabel = (doc: DocItem): string | null => {
    const parts: string[] = [];
    const visited = new Set<string>([doc.id]);
    let cursor = normalizeParentId(doc);
    while (cursor && !visited.has(cursor)) {
      visited.add(cursor);
      const folder = docById.get(cursor);
      if (!folder) break;
      parts.unshift(folder.title);
      cursor = normalizeParentId(folder);
    }
    return parts.length > 0 ? parts.join(" / ") : null;
  };

  const getDescendantIds = (rootIds: Iterable<string>): Set<string> => {
    const result = new Set<string>();
    const queue: string[] = [];
    for (const id of rootIds) {
      if (!result.has(id)) {
        result.add(id);
        queue.push(id);
      }
    }
    while (queue.length > 0) {
      const curr = queue.shift()!;
      const kids = childrenByParentId.get(curr) ?? [];
      for (const kid of kids) {
        if (!result.has(kid.id)) {
          result.add(kid.id);
          queue.push(kid.id);
        }
      }
    }
    return result;
  };

  const allFolderOptions = useMemo(() => {
    const out: Array<{ id: string; title: string; depth: number; pathLabel: string }> = [];
    const visited = new Set<string>();
    const walk = (parentId: string | null, depth: number, prefix: string) => {
      const kids = (childrenByParentId.get(parentId) ?? []).filter((d) => isFolderDoc(d));
      for (const f of kids) {
        if (visited.has(f.id)) continue;
        visited.add(f.id);
        const pathLabel = prefix ? `${prefix} / ${f.title}` : f.title;
        out.push({ id: f.id, title: f.title, depth, pathLabel });
        walk(f.id, depth + 1, pathLabel);
      }
    };
    walk(null, 0, "");
    return out;
  }, [childrenByParentId]);

  // Live FTS5 hits (server-filtered by read access) widen the local title/content filter.
  const ftsSnippets = useMemo(() => {
    const map = new Map<string, string>();
    if (q && ftsSearch.status === "ready") for (const h of ftsSearch.hits) map.set(h.docId, h.snippet);
    return map;
  }, [q, ftsSearch]);

  const baseDocs = useMemo(
    () =>
      scopeDocs.filter((d) => {
        if (q) {
          return (
            d.title.toLowerCase().includes(q) ||
            (typeof d.content === "string" && d.content.toLowerCase().includes(q)) ||
            ftsSnippets.has(d.id)
          );
        }
        return normalizeParentId(d) === currentFolderId;
      }),
    [scopeDocs, q, currentFolderId, docById, ftsSnippets],
  );

  const categoryCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const d of baseDocs) {
      const cat = ((d as DocWithCategory).category ?? "").trim();
      if (cat) counts.set(cat, (counts.get(cat) ?? 0) + 1);
    }
    return counts;
  }, [baseDocs]);

  const docs = useMemo(
    () =>
      baseDocs
        .filter((d) => {
          if (!selectedCategory) return true;
          const docCat = ((d as DocWithCategory).category ?? "").trim();
          return docCat === selectedCategory;
        })
        .sort((a, b) => {
          const aFolder = isFolderDoc(a) ? 0 : 1;
          const bFolder = isFolderDoc(b) ? 0 : 1;
          if (aFolder !== bFolder) return aFolder - bFolder;
          return b.updatedAt - a.updatedAt;
        }),
    [baseDocs, selectedCategory],
  );

  const showFolders = !selectedCategory && (currentFolderId === null || Boolean(q));
  const folders = useMemo(
    () =>
      !showFolders
        ? []
        : navFilter.kind === "all"
          ? snapshot.mountedFolders.filter((f) => !q || f.name.toLowerCase().includes(q) || f.rootPath.toLowerCase().includes(q))
          : navFilter.kind === "project"
            ? snapshot.mountedFolders.filter(
                (f) => f.projectId === navFilter.projectId && (!q || f.name.toLowerCase().includes(q) || f.rootPath.toLowerCase().includes(q)),
              )
            : [],
    [showFolders, navFilter, snapshot.mountedFolders, q],
  );

  const listRows = useMemo(
    () => sortRows([...docs.map(docToRow), ...folders.map(mountedFolderToRow)], sortSpec),
    [docs, folders, sortSpec],
  );

  const handleMountFolder = async () => {
    setWallError(null);
    setMountError(null);
    const picker = window.threePace?.pickFolder;
    if (typeof picker === "function") {
      try {
        const picked = await picker();
        if (!picked) return;
        const normalized = picked.trim().replace(/\/+$/, "");
        if (!normalized) return;
        const name = normalized.split("/").filter(Boolean).pop() || normalized;
        const ok = await desktopApi.mountFolder({
          rootPath: normalized,
          name,
          projectId: navFilter.kind === "project" ? navFilter.projectId : null,
        });
        if (!ok) {
          setWallError(`挂载文件夹「${name}」失败，请检查路径权限或服务连接`);
          return;
        }
        await refreshSnapshot();
        return;
      } catch {
        // Fallback to manual path input modal
      }
    }
    setMountModal(true);
  };

  const handleDeleteDocCard = async (doc: DocItem) => {
    setConfirmTarget(null);
    setWallError(null);
    const childCount = isFolderDoc(doc) ? (childrenByParentId.get(doc.id)?.length ?? 0) : 0;
    try {
      const ok = await desktopApi.deleteDoc(doc.id, { deleteChildren: false });
      if (!ok) {
        setWallError("删除失败，请稍后重试");
        return;
      }
      if (currentFolderId === doc.id) {
        setCurrentFolderId(normalizeParentId(doc));
      }
      await refreshSnapshot();
      if (isFolderDoc(doc) && childCount > 0) {
        showToast(`已删除文件夹，${childCount} 个子项已保留并移至上一级`);
      }
    } catch {
      setWallError("删除文档失败，无法连接本机服务");
    }
  };

  const handleUnmountFolderCard = async (folder: MountedFolder) => {
    setConfirmTarget(null);
    setWallError(null);
    const res = await desktopApi.unmountFolder(folder.id);
    if (!res.ok) {
      setWallError(res.error ?? "取消挂载失败，请稍后重试");
      return;
    }
    await refreshSnapshot();
  };

  const handleCreateFolder = async () => {
    if (creatingFolder) return;
    setCreatingFolder(true);
    setWallError(null);
    try {
      const created = await desktopApi.createDoc({
        title: "新建文件夹",
        kind: "folder",
        parentId: currentFolderId,
        projectId: navFilter.kind === "project" ? navFilter.projectId : null,
        ...(selectedCategory ? { category: selectedCategory } : {}),
        visibility: "private",
        content: "",
      });
      if (!created) {
        setWallError("新建文件夹失败，请检查本机服务连接");
        return;
      }
      await refreshSnapshot();
      startInlineRename(created);
    } finally {
      setCreatingFolder(false);
    }
  };

  const handleQuickCreate = async (kind: DocKind) => {
    setCreateMenuOpen(false);
    if (kind === "folder") {
      await handleCreateFolder();
      return;
    }
    const payload = getDefaultDocCreatePayload(
      kind,
      undefined,
      navFilter.kind === "project" ? navFilter.projectId : null,
    );
    const created = await desktopApi.createDoc({
      ...payload,
      parentId: currentFolderId,
      ...(selectedCategory ? { category: selectedCategory } : {}),
    });
    if (created) {
      onOpenDoc(created);
    }
    void refreshSnapshot();
  };

  /** Uploads one file into the current folder/category; throws a user-facing message on failure. */
  const uploadOneFile = async (
    file: File,
    ctx: { projectId: string | null; parentId: string | null; category: string | null },
  ): Promise<DocItem> => {
    const isPdf = file.type === "application/pdf" || /\.pdf$/i.test(file.name);
    const dataBase64 = await readFileAsBase64(file);
    if (isPdf) {
      const created = await desktopApi.createDoc({
        title: file.name.replace(/\.pdf$/i, "") || "未命名 PDF",
        kind: "pdf",
        projectId: ctx.projectId,
        parentId: ctx.parentId,
        ...(ctx.category ? { category: ctx.category } : {}),
        dataBase64,
        fileName: file.name,
      });
      if (!created) throw new Error("上传失败，请检查本机服务连接后重试");
      return created;
    }
    const mimeType = inferUploadMime(file);
    const att = await desktopApi.uploadAttachment({ name: file.name, mimeType, sizeBytes: file.size, dataBase64 });
    if (!att || !att.url) throw new Error("上传附件失败，请检查本机服务连接后重试");
    const created = await desktopApi.createDoc({
      title: stripFileExtension(file.name),
      kind: "file",
      projectId: ctx.projectId,
      parentId: ctx.parentId,
      ...(ctx.category ? { category: ctx.category } : {}),
      fileUrl: att.url,
      fileAttachmentId: att.id,
      fileName: file.name,
      fileSizeBytes: att.sizeBytes ?? file.size,
      fileMime: att.mimeType || mimeType,
    });
    if (!created) throw new Error("创建文件记录失败，请稍后重试");
    return created;
  };

  const uploadFiles = async (files: File[]) => {
    if (files.length === 0) return;
    setWallError(null);
    setUploadingFile(true);
    const ctx = {
      projectId: navFilter.kind === "project" ? navFilter.projectId : null,
      parentId: currentFolderId,
      category: selectedCategory,
    };
    const created: DocItem[] = [];
    const queue = new UploadQueue<File>(
      async (file) => {
        created.push(await uploadOneFile(file, ctx));
        void refreshSnapshot();
      },
      { onChange: setUploadItems },
    );
    uploadQueueRef.current = queue;
    try {
      await queue.addAll(files);
      if (created.length > 0) {
        await refreshSnapshot();
        if (files.length === 1 && created.length === 1) onOpenDoc(created[0]!);
        else showToast(`已上传 ${created.length} 个文件${selectedCategory ? `到「${selectedCategory}」` : ""}`);
      }
      if (queue.items.every((i) => i.status === "done")) setUploadItems([]);
    } finally {
      setUploadingFile(false);
    }
  };

  const handleFileInputChange = (e: ChangeEvent<HTMLInputElement>) => {
    const picked = Array.from(e.target.files ?? []);
    e.target.value = "";
    if (picked.length === 0) return;
    void uploadFiles(picked);
  };

  const isExternalFileDrag = (e: DragEvent) =>
    e.dataTransfer.types.includes("Files") && !e.dataTransfer.types.includes(DOC_DRAG_MIME);

  const handleDragEnter = (e: DragEvent<HTMLDivElement>) => {
    if (!isExternalFileDrag(e)) return;
    e.preventDefault();
    dragDepthRef.current += 1;
    setDraggingExternalFile(true);
  };

  const handleDragOver = (e: DragEvent<HTMLDivElement>) => {
    if (!isExternalFileDrag(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "copy";
  };

  const handleDragLeave = (e: DragEvent<HTMLDivElement>) => {
    if (!isExternalFileDrag(e)) return;
    e.preventDefault();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) setDraggingExternalFile(false);
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    if (!isExternalFileDrag(e)) return;
    e.preventDefault();
    dragDepthRef.current = 0;
    setDraggingExternalFile(false);
    const dropped = Array.from(e.dataTransfer.files);
    if (dropped.length === 0) return;
    void uploadFiles(dropped);
  };

  // Prune selection when visible docs list changes
  useEffect(() => {
    if (selectedIds.size === 0) return;
    const visibleSet = new Set(docs.map((d) => d.id));
    let changed = false;
    const next = new Set<string>();
    for (const id of selectedIds) {
      if (visibleSet.has(id)) next.add(id);
      else changed = true;
    }
    if (changed) {
      setSelectedIds(next);
      if (next.size === 0) {
        setBatchCategoryMenuOpen(false);
        setBatchFolderMenuOpen(false);
        setBatchConfirmDelete(false);
      }
    }
  }, [docs, selectedIds]);

  // Close batch category & folder menus on outside click / Escape
  useEffect(() => {
    if (!batchCategoryMenuOpen && !batchFolderMenuOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest("[data-batch-category-popover]")) return;
      if (target?.closest("[data-batch-folder-popover]")) return;
      setBatchCategoryMenuOpen(false);
      setBatchFolderMenuOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setBatchCategoryMenuOpen(false);
        setBatchFolderMenuOpen(false);
      }
    };
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [batchCategoryMenuOpen, batchFolderMenuOpen]);

  const clearSelection = () => {
    setSelectedIds(new Set());
    setLastSelectedDocId(null);
    setBatchCategoryMenuOpen(false);
    setBatchFolderMenuOpen(false);
    setBatchConfirmDelete(false);
  };

  const toggleDocSelection = (docId: string, shiftKey = false) => {
    setBatchConfirmDelete(false);
    if (shiftKey && lastSelectedDocId) {
      const idxA = docs.findIndex((d) => d.id === lastSelectedDocId);
      const idxB = docs.findIndex((d) => d.id === docId);
      if (idxA >= 0 && idxB >= 0) {
        const [start, end] = idxA < idxB ? [idxA, idxB] : [idxB, idxA];
        setSelectedIds((prev) => {
          const next = new Set(prev);
          for (let i = start; i <= end; i += 1) {
            next.add(docs[i]!.id);
          }
          return next;
        });
        setLastSelectedDocId(docId);
        return;
      }
    }
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(docId)) next.delete(docId);
      else next.add(docId);
      return next;
    });
    setLastSelectedDocId(docId);
  };

  const handleCardClick = (e: MouseEvent<HTMLDivElement>, doc: DocItem) => {
    if (renamingDocId === doc.id) return;
    if (e.metaKey || e.ctrlKey) {
      e.preventDefault();
      toggleDocSelection(doc.id, false);
      return;
    }
    if (e.shiftKey) {
      e.preventDefault();
      toggleDocSelection(doc.id, true);
      return;
    }
    if (multiSelectMode) {
      e.preventDefault();
      toggleDocSelection(doc.id, false);
      return;
    }
    if (isFolderDoc(doc)) {
      clearSelection();
      setCurrentFolderId(doc.id);
      return;
    }
    onOpenDoc(doc);
  };

  const rowDoc = (row: FileRow): DocItem | null => (row.docId ? (docById.get(row.docId) ?? null) : null);
  const selectedRowIds = useMemo(() => new Set(Array.from(selectedIds, (id) => `doc:${id}`)), [selectedIds]);
  const handleListSelection = (next: Set<string>) => {
    const ids = new Set<string>();
    for (const id of next) if (id.startsWith("doc:")) ids.add(id.slice(4));
    setBatchConfirmDelete(false);
    setSelectedIds(ids);
  };
  const activateRow = (row: FileRow) => {
    // Mounted folders and archives open INSIDE the list (unified navigation), not in a separate surface.
    const loc = locationForRow(row);
    if (loc && loc.kind !== "docs") {
      clearSelection();
      setBrowseLoc(loc);
      return;
    }
    const d = rowDoc(row);
    if (!d) return;
    if (isFolderDoc(d)) {
      clearSelection();
      setCurrentFolderId(d.id);
      return;
    }
    onOpenDoc(d);
  };
  const selectedDocs = docs.filter((d) => selectedIds.has(d.id));
  const selectedRows = selectedDocs.map(docToRow);

  const startInlineRename = (doc: DocItem) => {
    setConfirmTarget(null);
    setCategoryMenuDocId(null);
    setRenamingDocId(doc.id);
    setRenameDraft(doc.title);
  };

  const commitInlineRename = async (doc: DocItem) => {
    const trimmed = renameDraft.trim();
    setRenamingDocId(null);
    if (!trimmed || trimmed === doc.title || savingRename) return;
    setSavingRename(true);
    setWallError(null);
    try {
      const ok = await desktopApi.patchDoc(doc.id, { title: trimmed });
      if (!ok) {
        setWallError("重命名失败，请稍后重试");
        return;
      }
      await refreshSnapshot();
    } finally {
      setSavingRename(false);
    }
  };

  const handleBatchMoveCategory = async (ids: string[], category: string | null) => {
    if (ids.length === 0 || batchBusy) return;
    setBatchBusy(true);
    setWallError(null);
    try {
      const res = await desktopApi.batchDocs({ ids, action: "move_category", category });
      if (!res.ok) {
        setWallError(res.error ?? "批量移动分类失败，请稍后重试");
        return;
      }
      clearSelection();
      await refreshSnapshot();
      showToast(
        category
          ? `已将 ${ids.length} 项移动到「${category}」`
          : `已取消 ${ids.length} 项的分类`,
      );
    } finally {
      setBatchBusy(false);
    }
  };

  const handleBatchMoveFolder = async (ids: string[], targetParentId: string | null) => {
    if (ids.length === 0 || batchBusy) return;
    const blocked = getDescendantIds(ids);
    if (targetParentId && blocked.has(targetParentId)) {
      setWallError("不能将文件夹移动到自身或其子文件夹中");
      return;
    }
    const validIds = ids.filter((id) => id !== targetParentId);
    if (validIds.length === 0) return;

    setBatchBusy(true);
    setWallError(null);
    try {
      const res = await desktopApi.batchDocs({
        ids: validIds,
        action: "move_folder",
        parentId: targetParentId,
      });
      if (!res.ok) {
        setWallError(res.error ?? "移动到文件夹失败，请稍后重试");
        return;
      }
      clearSelection();
      await refreshSnapshot();
      const targetFolder = targetParentId ? docById.get(targetParentId) : null;
      showToast(
        targetFolder
          ? `已将 ${validIds.length} 项移动到「${targetFolder.title}」`
          : `已将 ${validIds.length} 项移动到根目录`,
      );
    } finally {
      setBatchBusy(false);
    }
  };

  const handleBatchDelete = async () => {
    const ids = Array.from(selectedIds);
    if (ids.length === 0 || batchBusy) return;
    const hasNonEmptyFolder = ids.some((id) => {
      const d = docById.get(id);
      return Boolean(d && isFolderDoc(d) && (childrenByParentId.get(d.id)?.length ?? 0) > 0);
    });
    setBatchBusy(true);
    setWallError(null);
    try {
      const res = await desktopApi.batchDocs({ ids, action: "delete", deleteChildren: false });
      if (!res.ok) {
        setWallError(res.error ?? "批量删除失败，请稍后重试");
        return;
      }
      clearSelection();
      setMultiSelectMode(false);
      await refreshSnapshot();
      showToast(
        hasNonEmptyFolder
          ? `已删除 ${ids.length} 项（文件夹内子项已保留）`
          : `已删除 ${ids.length} 项文档`,
      );
    } finally {
      setBatchBusy(false);
    }
  };

  const extractDraggedDocIds = (e: DragEvent<HTMLElement>): string[] => {
    let ids: string[] = [];
    try {
      const raw = e.dataTransfer.getData(DOC_DRAG_MIME);
      const parsed = raw ? (JSON.parse(raw) as unknown) : null;
      if (Array.isArray(parsed)) {
        ids = parsed.filter((x): x is string => typeof x === "string" && x.length > 0);
      }
    } catch {
      // fallback below
    }
    if (ids.length === 0 && draggingDocIds && draggingDocIds.length > 0) {
      ids = draggingDocIds;
    }
    return ids;
  };

  const canDropIntoFolder = (targetFolderId: string | null): boolean => {
    if (!draggingDocIds || draggingDocIds.length === 0) return true;
    if (targetFolderId === null) {
      return draggingDocIds.some((id) => {
        const d = docById.get(id);
        return Boolean(d && normalizeParentId(d) !== null);
      });
    }
    const blocked = getDescendantIds(draggingDocIds);
    return !blocked.has(targetFolderId);
  };

  const handleFolderDropTargetDragOver = (
    e: DragEvent<HTMLElement>,
    targetFolderId: string | null,
  ) => {
    if (!e.dataTransfer.types.includes(DOC_DRAG_MIME)) return;
    if (!canDropIntoFolder(targetFolderId)) return;
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = "move";
    const key = targetFolderId ?? "__root__";
    if (dragOverFolderId !== key) setDragOverFolderId(key);
  };

  const handleFolderDropTargetDragLeave = (
    e: DragEvent<HTMLElement>,
    targetFolderId: string | null,
  ) => {
    if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
    const key = targetFolderId ?? "__root__";
    if (dragOverFolderId === key) setDragOverFolderId(null);
  };

  const handleFolderDropTargetDrop = (
    e: DragEvent<HTMLElement>,
    targetFolderId: string | null,
  ) => {
    if (!e.dataTransfer.types.includes(DOC_DRAG_MIME)) return;
    e.preventDefault();
    e.stopPropagation();
    setDragOverFolderId(null);
    const ids = extractDraggedDocIds(e);
    setDraggingDocIds(null);
    if (ids.length > 0) {
      void handleBatchMoveFolder(ids, targetParentIdOrNull(targetFolderId));
    }
  };

  const targetParentIdOrNull = (id: string | null): string | null => (id ? id : null);

  const handleCategoryPillDragOver = (e: DragEvent<HTMLElement>, targetKey: string) => {
    if (!e.dataTransfer.types.includes(DOC_DRAG_MIME)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    if (dragOverCategory !== targetKey) setDragOverCategory(targetKey);
  };

  const handleCategoryPillDragLeave = (e: DragEvent<HTMLElement>, targetKey: string) => {
    if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
    if (dragOverCategory === targetKey) setDragOverCategory(null);
  };

  const handleCategoryPillDrop = (e: DragEvent<HTMLElement>, category: string | null) => {
    if (!e.dataTransfer.types.includes(DOC_DRAG_MIME)) return;
    e.preventDefault();
    e.stopPropagation();
    setDragOverCategory(null);
    let ids: string[] = [];
    try {
      const raw = e.dataTransfer.getData(DOC_DRAG_MIME);
      const parsed = raw ? (JSON.parse(raw) as unknown) : null;
      if (Array.isArray(parsed)) {
        ids = parsed.filter((x): x is string => typeof x === "string" && x.length > 0);
      }
    } catch {
      // fallback below
    }
    if (ids.length === 0 && draggingDocIds && draggingDocIds.length > 0) {
      ids = draggingDocIds;
    }
    setDraggingDocIds(null);
    if (ids.length > 0) {
      void handleBatchMoveCategory(ids, category);
    }
  };

  const activeFolder = currentFolderId ? (docById.get(currentFolderId) ?? null) : null;
  const parentFolderId = activeFolder ? normalizeParentId(activeFolder) : null;
  const parentFolder = parentFolderId ? (docById.get(parentFolderId) ?? null) : null;

  // Support Escape, Cmd+[, Ctrl+[, or Alt+ArrowLeft to navigate up one folder level
  useEffect(() => {
    if (!currentFolderId) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing) return;
      const target = e.target as HTMLElement | null;
      const isEditable =
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        Boolean(target?.isContentEditable);
      if (isEditable) return;
      if (
        createMenuOpen ||
        categoryMenuDocId !== null ||
        renamingDocId !== null ||
        addingCategory ||
        mountModal ||
        confirmTarget !== null ||
        forwardTarget !== null ||
        renameReviewOpen ||
        batchShareOpen ||
        versionDocId !== null
      ) {
        return;
      }
      const isBackShortcut =
        (e.key === "Escape" && !e.metaKey && !e.ctrlKey && !e.altKey) ||
        (e.key === "[" && (e.metaKey || e.ctrlKey) && !e.altKey) ||
        (e.key === "ArrowLeft" && e.altKey && !e.metaKey && !e.ctrlKey);
      if (isBackShortcut) {
        e.preventDefault();
        clearSelection();
        setSelectedCategory(null);
        setCurrentFolderId(parentFolderId);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    currentFolderId,
    parentFolderId,
    createMenuOpen,
    categoryMenuDocId,
    renamingDocId,
    addingCategory,
    mountModal,
    confirmTarget,
    forwardTarget,
    renameReviewOpen,
    batchShareOpen,
    versionDocId,
  ]);

  const visibleCategoriesInFolder = useMemo(
    () => customCategories.filter((cat) => (categoryCounts.get(cat) ?? 0) > 0),
    [customCategories, categoryCounts],
  );
  const categoriesToRender = currentFolderId !== null ? visibleCategoriesInFolder : customCategories;
  const showCategoryBar = currentFolderId === null || visibleCategoriesInFolder.length > 0;

  const headerTitle =
    navFilter.kind === "private"
      ? "我的文档"
      : navFilter.kind === "shared"
        ? "共享给我"
        : navFilter.kind === "project"
          ? activeProject?.name ?? "项目文档"
          : navFilter.kind === "trash"
            ? "回收站"
            : "全部文档";

  const headerSubtitle =
    navFilter.kind === "private"
      ? "仅自己可见的私有文档、表格、白板与幻灯片。"
      : navFilter.kind === "shared"
        ? "已与项目或好友共享的协作文档。"
        : navFilter.kind === "project"
          ? activeProject?.description || "该项目下的共享文档、表格与挂载代码目录。"
          : navFilter.kind === "trash"
            ? "删除的文件保留 30 天，可整组恢复或彻底删除。"
            : "所有文档、表格、白板、幻灯片和挂载的本地代码目录都在这里，点开即可编辑或召唤 AI 协同。";

  return (
    <div
      className="relative flex h-full min-w-0 flex-1 flex-col overflow-hidden"
      style={{ background: "var(--bg-canvas)" }}
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      <input
        ref={fileInputRef}
        type="file"
        multiple
        className="hidden"
        onChange={handleFileInputChange}
      />
      {draggingExternalFile ? (
        <div
          className="pointer-events-none absolute inset-3 z-40 flex flex-col items-center justify-center gap-2 rounded-[18px]"
          style={{
            background: "color-mix(in srgb, var(--bg-elevated) 92%, transparent)",
            border: "1.5px dashed var(--ink-primary)",
            backdropFilter: "blur(6px)",
          }}
        >
          <Upload size={22} strokeWidth={1.6} style={{ color: "var(--ink-primary)" }} />
          <div style={{ fontSize: 14, fontWeight: 500, color: "var(--ink-primary)" }}>
            松开即可上传文件{selectedCategory ? `到「${selectedCategory}」` : ""}
          </div>
          <div style={{ fontSize: 12, color: "var(--ink-tertiary)" }}>
            任意格式 · 单个文件不超过 64 MB · 最多 2 个并行上传
          </div>
        </div>
      ) : null}
      <header className="app-drag-region shrink-0 px-8 pt-6 pb-4" style={{ borderBottom: "0.5px solid var(--edge-hairline)" }}>
        <div className="mx-auto flex w-full max-w-[1040px] flex-col gap-4">
          <div className="flex flex-wrap items-center justify-between gap-4">
            {activeFolder ? (
              <div className="app-no-drag flex min-w-0 flex-1 flex-col gap-1.5">
                <div className="flex min-w-0 items-center gap-2.5">
                  <button
                    type="button"
                    onClick={() => {
                      clearSelection();
                      setSelectedCategory(null);
                      setCurrentFolderId(parentFolderId);
                    }}
                    title={parentFolder ? `返回「${parentFolder.title}」(Esc / ⌘[)` : "返回全部文档 (Esc / ⌘[)"}
                    className="tp-press inline-flex h-[30px] shrink-0 items-center gap-1.5 rounded-full px-3 text-[12.5px] font-medium transition-colors hover:bg-[var(--bg-hover)] cursor-pointer"
                    style={{
                      background: "var(--bg-elevated)",
                      color: "var(--ink-primary)",
                      border: "0.5px solid var(--edge-hairline)",
                      boxShadow: "0 1px 2px rgba(15, 23, 42, 0.04)",
                    }}
                  >
                    <ArrowLeft size={13.5} strokeWidth={1.9} />
                    <span>返回</span>
                  </button>
                  <span
                    className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-[8px]"
                    style={{
                      background: "var(--bg-subtle)",
                      border: "0.5px solid var(--edge-hairline)",
                      color: "var(--ink-secondary)",
                    }}
                  >
                    <FolderOpen size={15} strokeWidth={1.85} />
                  </span>
                  <h1 className="tp-title truncate" style={{ fontSize: 20, fontWeight: 620, lineHeight: 1.2 }}>
                    {activeFolder.title}
                  </h1>
                  <span
                    className="tp-tabular shrink-0 rounded-full px-2 py-0.5"
                    style={{
                      fontSize: 11.5,
                      fontWeight: 500,
                      background: "var(--bg-subtle)",
                      color: "var(--ink-tertiary)",
                    }}
                  >
                    {docs.length} 项
                  </span>
                </div>
                {/* Clean clickable breadcrumb directly under folder title */}
                {breadcrumbChain.length > 0 ? (
                  <nav
                    aria-label="文件夹路径"
                    className="flex flex-wrap items-center gap-1 text-[12px]"
                  >
                    <button
                      type="button"
                      onClick={() => {
                        clearSelection();
                        setSelectedCategory(null);
                        setCurrentFolderId(null);
                      }}
                      onDragOver={(e) => handleFolderDropTargetDragOver(e, null)}
                      onDragLeave={(e) => handleFolderDropTargetDragLeave(e, null)}
                      onDrop={(e) => handleFolderDropTargetDrop(e, null)}
                      title={draggingDocIds ? "松开以移动到根目录" : "返回全部文件"}
                      className="tp-press inline-flex h-[24px] items-center gap-1 rounded-full px-2 font-medium transition-all hover:bg-[var(--bg-hover)] cursor-pointer"
                      style={{
                        background: dragOverFolderId === "__root__" ? "color-mix(in srgb, var(--ink-primary) 14%, transparent)" : "transparent",
                        color: dragOverFolderId === "__root__" ? "var(--ink-primary)" : "var(--ink-tertiary)",
                        border: dragOverFolderId === "__root__" ? "1px solid var(--ink-primary)" : "0.5px solid transparent",
                      }}
                    >
                      <Home size={11.5} strokeWidth={1.8} />
                      <span>全部文件</span>
                    </button>
                    {breadcrumbChain.map((crumb, idx) => {
                      const isLast = idx === breadcrumbChain.length - 1;
                      const isDropTarget = dragOverFolderId === crumb.id;
                      return (
                        <div key={crumb.id} className="flex items-center gap-0.5">
                          <ChevronRight size={12} className="shrink-0 opacity-45" style={{ color: "var(--ink-muted)" }} />
                          {isLast ? (
                            <span
                              className="inline-flex h-[24px] max-w-[200px] items-center gap-1 rounded-full px-2 font-medium"
                              style={{ color: "var(--ink-primary)" }}
                            >
                              <span className="truncate">{crumb.title}</span>
                            </span>
                          ) : (
                            <button
                              type="button"
                              onClick={() => {
                                clearSelection();
                                setSelectedCategory(null);
                                setCurrentFolderId(crumb.id);
                              }}
                              onDragOver={(e) => handleFolderDropTargetDragOver(e, crumb.id)}
                              onDragLeave={(e) => handleFolderDropTargetDragLeave(e, crumb.id)}
                              onDrop={(e) => handleFolderDropTargetDrop(e, crumb.id)}
                              title={draggingDocIds ? `松开以移动到「${crumb.title}」` : `进入「${crumb.title}」`}
                              className="tp-press inline-flex h-[24px] max-w-[180px] items-center gap-1 rounded-full px-2 font-medium transition-all hover:bg-[var(--bg-hover)] cursor-pointer"
                              style={{
                                background: isDropTarget ? "color-mix(in srgb, var(--ink-primary) 14%, transparent)" : "transparent",
                                color: isDropTarget ? "var(--ink-primary)" : "var(--ink-tertiary)",
                                border: isDropTarget ? "1px solid var(--ink-primary)" : "0.5px solid transparent",
                              }}
                            >
                              <span className="truncate">{crumb.title}</span>
                            </button>
                          )}
                        </div>
                      );
                    })}
                  </nav>
                ) : null}
              </div>
            ) : (
              <div className="flex min-w-0 items-center gap-3">
                {activeProject ? <ProjectLogo project={activeProject} size={36} /> : null}
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <h1 className="tp-title truncate" style={{ fontSize: 21, fontWeight: 600, lineHeight: 1.2 }}>
                      {headerTitle}
                    </h1>
                    {currentFolderId === null && !q && !selectedCategory && scopeDocs.length > docs.length ? (
                      <span
                        className="tp-tabular shrink-0"
                        style={{ fontSize: 12, color: "var(--ink-muted)" }}
                        title={`当前根目录 ${docs.length + folders.length} 项，含文件夹内共 ${scopeDocs.length} 份文件`}
                      >
                        根目录 {docs.length + folders.length} · 共 {scopeDocs.length} 份
                      </span>
                    ) : (
                      <span className="tp-tabular shrink-0" style={{ fontSize: 12, color: "var(--ink-muted)" }}>
                        {docs.length + folders.length}
                      </span>
                    )}
                  </div>
                  <p className="mt-1 truncate" style={{ fontSize: 12.5, color: "var(--ink-tertiary)", margin: 0 }}>
                    {headerSubtitle}
                  </p>
                </div>
              </div>
            )}

            {/* wraps (never clips) on narrow windows: every control stays reachable at 640px */}
            <div data-files-toolbar className="app-no-drag flex min-w-0 max-w-full flex-wrap items-center justify-end gap-2 [&_button]:whitespace-nowrap">
              <div
                className="flex h-[30px] w-[204px] min-w-[150px] shrink items-center gap-2 rounded-full px-3"
                style={{ background: "var(--bg-subtle)", border: "0.5px solid var(--edge-hairline)" }}
              >
                {ftsSearch.status === "loading" ? (
                  <Loader2 size={13} className="animate-spin" style={{ color: "var(--ink-tertiary)" }} />
                ) : (
                  <Search size={13} style={{ color: "var(--ink-tertiary)" }} />
                )}
                <input
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="搜索文件名与全文…"
                  className="min-w-0 flex-1 bg-transparent outline-none"
                  style={{ fontSize: 12.5, color: "var(--ink-primary)" }}
                />
              </div>
              <div
                role="group"
                aria-label="视图"
                className="flex h-[30px] shrink-0 items-center rounded-full p-0.5"
                style={{ background: "var(--bg-subtle)", border: "0.5px solid var(--edge-hairline)" }}
              >
                {(["list", "grid"] as const).map((mode) => {
                  const active = viewMode === mode;
                  const ModeIcon = mode === "list" ? ListIcon : LayoutGrid;
                  return (
                    <button
                      key={mode}
                      type="button"
                      data-view-mode={mode}
                      aria-pressed={active}
                      title={mode === "list" ? "列表视图" : "网格视图"}
                      onClick={() => {
                        setViewMode(mode);
                        writeViewMode(typeof window !== "undefined" ? window.localStorage : null, mode);
                      }}
                      className="tp-press inline-flex h-[26px] w-[30px] cursor-pointer items-center justify-center rounded-full border-0"
                      style={{
                        background: active ? "var(--bg-elevated)" : "transparent",
                        color: active ? "var(--ink-primary)" : "var(--ink-tertiary)",
                        boxShadow: active ? "var(--shadow-xs)" : undefined,
                      }}
                    >
                      <ModeIcon size={14} strokeWidth={1.8} />
                    </button>
                  );
                })}
              </div>
              <Button
                size="sm"
                variant={multiSelectMode || selectedIds.size > 0 ? "primary" : "secondary"}
                onClick={() => {
                  if (multiSelectMode || selectedIds.size > 0) {
                    setMultiSelectMode(false);
                    clearSelection();
                  } else {
                    setMultiSelectMode(true);
                  }
                }}
              >
                <CheckSquare size={14} />
                {selectedIds.size > 0 ? `多选 (${selectedIds.size})` : "多选"}
              </Button>
              <Button
                size="sm"
                variant="secondary"
                disabled={uploadingFile}
                onClick={() => fileInputRef.current?.click()}
              >
                {uploadingFile ? <Loader2 size={14} className="animate-spin" /> : <Upload size={14} />}
                {uploadingFile ? "上传中…" : "上传文件"}
              </Button>
              <Button size="sm" variant="secondary" onClick={() => void handleMountFolder()}>
                <FolderGit2 size={14} /> 挂载代码
              </Button>
              <div ref={createMenuRef} className="relative">
                <Button size="sm" variant="primary" onClick={() => setCreateMenuOpen((v) => !v)}>
                  <Plus size={14} /> 新建
                  <ChevronDown size={13} className="opacity-80" />
                </Button>
                {createMenuOpen ? (
                  <div
                    className="tp-popover absolute right-0 top-full z-50 mt-1.5 w-[248px] p-1.5"
                    style={{ borderRadius: 14 }}
                  >
                    {PRIMARY_CREATE_ITEMS.map(({ kind, label, desc, Icon }) => (
                      <button
                        key={kind}
                        type="button"
                        onClick={() => void handleQuickCreate(kind)}
                        className="flex w-full items-center gap-2.5 rounded-[9px] px-2.5 py-2 text-left transition-colors hover:bg-[var(--bg-hover)] cursor-pointer border-0 bg-transparent"
                      >
                        <span
                          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-[7px]"
                          style={{ background: "var(--bg-subtle)", color: "var(--ink-primary)" }}
                        >
                          <Icon size={14} strokeWidth={1.7} />
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-[12.5px] font-medium" style={{ color: "var(--ink-primary)" }}>
                            {label}
                          </span>
                          <span className="block truncate text-[10.5px]" style={{ color: "var(--ink-tertiary)" }}>
                            {desc}
                          </span>
                        </span>
                      </button>
                    ))}
                    <div className="my-1" style={{ borderTop: "0.5px solid var(--edge-hairline)" }} />
                    <button
                      type="button"
                      onClick={() => {
                        setCreateMenuOpen(false);
                        fileInputRef.current?.click();
                      }}
                      className="flex w-full items-center gap-2.5 rounded-[9px] px-2.5 py-2 text-left transition-colors hover:bg-[var(--bg-hover)] cursor-pointer border-0 bg-transparent"
                    >
                      <span
                        className="flex h-7 w-7 shrink-0 items-center justify-center rounded-[7px]"
                        style={{ background: "var(--bg-subtle)", color: "var(--ink-primary)" }}
                      >
                        <Upload size={14} strokeWidth={1.7} />
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-[12.5px] font-medium" style={{ color: "var(--ink-primary)" }}>
                          上传文件
                        </span>
                        <span className="block truncate text-[10.5px]" style={{ color: "var(--ink-tertiary)" }}>
                          导入 PDF、ZIP 压缩包或办公文件预览与共享
                        </span>
                      </span>
                    </button>
                    <div className="my-1" style={{ borderTop: "0.5px solid var(--edge-hairline)" }} />
                    <button
                      type="button"
                      aria-expanded={experimentalMenuOpen}
                      onClick={() => setExperimentalMenuOpen((v) => !v)}
                      className="flex w-full items-center justify-between gap-2 rounded-[9px] px-2.5 py-1.5 text-left transition-colors hover:bg-[var(--bg-hover)] cursor-pointer border-0 bg-transparent"
                    >
                      <span className="text-[11.5px] font-medium" style={{ color: "var(--ink-tertiary)" }}>
                        更多实验工具
                      </span>
                      <span style={{ color: "var(--ink-muted)" }}>
                        {experimentalMenuOpen ? <ChevronDown size={12.5} /> : <ChevronRight size={12.5} />}
                      </span>
                    </button>
                    {experimentalMenuOpen ? (
                      <div className="mt-0.5 flex flex-col gap-0.5 pl-1">
                        {EXPERIMENTAL_CREATE_ITEMS.map(({ kind, label, desc, Icon }) => (
                          <button
                            key={kind}
                            type="button"
                            onClick={() => void handleQuickCreate(kind)}
                            className="flex w-full items-center gap-2.5 rounded-[9px] px-2 py-1.5 text-left transition-colors hover:bg-[var(--bg-hover)] cursor-pointer border-0 bg-transparent"
                          >
                            <span
                              className="flex h-6 w-6 shrink-0 items-center justify-center rounded-[6px]"
                              style={{ background: "var(--bg-subtle)", color: "var(--ink-secondary)" }}
                            >
                              <Icon size={13} strokeWidth={1.7} />
                            </span>
                            <span className="min-w-0 flex-1">
                              <span className="block truncate text-[12px] font-medium" style={{ color: "var(--ink-primary)" }}>
                                {label}
                              </span>
                              <span className="block truncate text-[10px]" style={{ color: "var(--ink-tertiary)" }}>
                                {desc}
                              </span>
                            </span>
                          </button>
                        ))}
                      </div>
                    ) : null}
                  </div>
                ) : null}
              </div>
            </div>
          </div>

          {/* Single Refined Category Bar (hidden inside folders when no categories have items) */}
          {showCategoryBar ? (
          <div className="app-no-drag flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setSelectedCategory(null)}
              onDragOver={(e) => handleCategoryPillDragOver(e, "__all__")}
              onDragLeave={(e) => handleCategoryPillDragLeave(e, "__all__")}
              onDrop={(e) => handleCategoryPillDrop(e, null)}
              title={draggingDocIds ? "松开以取消所选文档的分类" : undefined}
              className="tp-press inline-flex h-[30px] shrink-0 items-center gap-1.5 rounded-full px-3 text-[12px] font-medium transition-all duration-150 cursor-pointer"
              style={{
                background: selectedCategory === null ? "var(--ink-primary)" : "var(--bg-elevated)",
                color: selectedCategory === null ? "var(--bg-canvas)" : "var(--ink-secondary)",
                border:
                  dragOverCategory === "__all__"
                    ? "1px solid var(--ink-primary)"
                    : selectedCategory === null
                      ? "0.5px solid var(--ink-primary)"
                      : "0.5px solid var(--edge-hairline)",
                boxShadow:
                  dragOverCategory === "__all__"
                    ? "0 0 0 2px color-mix(in srgb, var(--ink-primary) 35%, transparent), 0 4px 12px color-mix(in srgb, var(--ink-primary) 16%, transparent)"
                    : selectedCategory === null
                      ? "var(--shadow-xs)"
                      : "none",
                transform: dragOverCategory === "__all__" ? "scale(1.04)" : undefined,
              }}
            >
              <span>全部</span>
              <span className="tabular-nums text-[11px] opacity-70">{baseDocs.length}</span>
            </button>
            {categoriesToRender.map((cat) => {
              const active = selectedCategory === cat;
              const isDropTarget = dragOverCategory === cat;
              const count = categoryCounts.get(cat) ?? 0;
              const palette = getCategoryPalette(cat);
              return (
                <div
                  key={cat}
                  onDragOver={(e) => handleCategoryPillDragOver(e, cat)}
                  onDragLeave={(e) => handleCategoryPillDragLeave(e, cat)}
                  onDrop={(e) => handleCategoryPillDrop(e, cat)}
                  className="group/cat inline-flex h-[30px] shrink-0 items-center rounded-full transition-all duration-150"
                  style={{
                    background: isDropTarget
                      ? "var(--selection-bg)"
                      : active
                        ? "var(--ink-primary)"
                        : palette.bg,
                    color: isDropTarget
                      ? "var(--ink-primary)"
                      : active
                        ? "var(--bg-canvas)"
                        : palette.text,
                    border: isDropTarget
                      ? "1px solid var(--ink-primary)"
                      : active
                        ? "0.5px solid var(--ink-primary)"
                        : `0.5px solid ${palette.border}`,
                    boxShadow: isDropTarget
                      ? "0 0 0 2px color-mix(in srgb, var(--ink-primary) 35%, transparent), 0 4px 12px color-mix(in srgb, var(--ink-primary) 18%, transparent)"
                      : active
                        ? "var(--shadow-xs)"
                        : "none",
                    transform: isDropTarget ? "scale(1.05)" : undefined,
                  }}
                >
                  <button
                    type="button"
                    onClick={() => setSelectedCategory(active ? null : cat)}
                    className={cn(
                      "inline-flex h-full items-center gap-1.5 border-0 bg-transparent pl-3 pr-3 text-[12px] font-medium transition-[padding] duration-150 cursor-pointer",
                      currentFolderId === null && "group-hover/cat:pr-1",
                    )}
                    style={{ color: "inherit" }}
                  >
                    <span
                      className="h-1.5 w-1.5 shrink-0 rounded-full"
                      style={{ background: active ? "var(--bg-canvas)" : palette.dot }}
                    />
                    <span>{cat}</span>
                    <span className="tabular-nums text-[11px] opacity-70">{count}</span>
                  </button>
                  {currentFolderId === null ? (
                    <button
                      type="button"
                      aria-label={`删除类别 ${cat}`}
                      title={`删除类别「${cat}」`}
                      onClick={(e) => {
                        e.stopPropagation();
                        void handleDeleteCategory(cat);
                      }}
                      className="inline-flex h-5 w-0 items-center justify-center overflow-hidden rounded-full border-0 bg-transparent opacity-0 transition-all duration-150 group-hover/cat:mr-1.5 group-hover/cat:w-5 group-hover/cat:opacity-80 hover:!opacity-100 hover:bg-black/10 dark:hover:bg-white/15 cursor-pointer"
                      style={{ color: "inherit" }}
                    >
                      <X size={11} strokeWidth={2} />
                    </button>
                  ) : null}
                </div>
              );
            })}
            {currentFolderId === null ? (
              addingCategory ? (
                <div
                  className="inline-flex h-[30px] items-center gap-1 rounded-full pl-3 pr-1.5 transition-all"
                  style={{
                    background: "var(--bg-elevated)",
                    border: "0.5px solid var(--edge-strong)",
                    boxShadow: "var(--shadow-xs)",
                  }}
                >
                  <input
                    autoFocus
                    value={newCategoryName}
                    onChange={(e) => setNewCategoryName(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                        e.preventDefault();
                        void handleAddCategory();
                      } else if (e.key === "Escape") {
                        setAddingCategory(false);
                        setNewCategoryName("");
                      }
                    }}
                    placeholder="输入类别名称…"
                    disabled={savingCategory}
                    className="w-[108px] border-0 bg-transparent text-[12px] font-medium outline-none"
                    style={{ color: "var(--ink-primary)" }}
                  />
                  <button
                    type="button"
                    disabled={!newCategoryName.trim() || savingCategory}
                    onClick={() => void handleAddCategory()}
                    title="保存"
                    className="inline-flex h-5 w-5 items-center justify-center rounded-full border-0 bg-transparent transition-colors hover:bg-[var(--bg-hover)] cursor-pointer disabled:opacity-35"
                    style={{ color: "var(--ink-primary)" }}
                  >
                    <Check size={12.5} strokeWidth={2} />
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setAddingCategory(false);
                      setNewCategoryName("");
                    }}
                    title="取消"
                    className="inline-flex h-5 w-5 items-center justify-center rounded-full border-0 bg-transparent transition-colors hover:bg-[var(--bg-hover)] cursor-pointer"
                    style={{ color: "var(--ink-muted)" }}
                  >
                    <X size={12} strokeWidth={2} />
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setAddingCategory(true)}
                  className="tp-press inline-flex h-[30px] shrink-0 items-center gap-1.5 rounded-full px-3 text-[12px] font-medium transition-all duration-150 hover:bg-[var(--bg-hover)] cursor-pointer"
                  style={{
                    background: "transparent",
                    color: "var(--ink-tertiary)",
                    border: "0.5px dashed var(--edge-strong)",
                  }}
                >
                  <Plus size={12.5} strokeWidth={1.8} />
                  <span>新建类别</span>
                </button>
              )
            ) : null}

            <button
              type="button"
              disabled={creatingFolder}
              onClick={() => void handleCreateFolder()}
              className="tp-press inline-flex h-[30px] shrink-0 items-center gap-1.5 rounded-full px-3 text-[12px] font-medium transition-all duration-150 hover:bg-[var(--bg-hover)] cursor-pointer disabled:opacity-50"
              style={{
                background: "var(--bg-elevated)",
                color: "var(--ink-primary)",
                border: "0.5px solid var(--edge-hairline)",
              }}
            >
              {creatingFolder ? (
                <Loader2 size={13} className="animate-spin" />
              ) : (
                <FolderPlus size={13.5} strokeWidth={1.75} style={{ color: "var(--ink-secondary)" }} />
              )}
              <span>新建文件夹</span>
            </button>
          </div>
          ) : null}
        </div>
      </header>

      <div className={viewMode === "list" ? "flex min-h-0 flex-1 flex-col px-8 pt-3 pb-4" : "flex-1 overflow-y-auto px-8 pt-3 pb-12"}>
        <div className={viewMode === "list" ? "mx-auto flex min-h-0 w-full max-w-[1040px] flex-1 flex-col" : "mx-auto w-full max-w-[1040px]"}>
          {wallError ? (
            <div
              className="mb-3 flex items-center justify-between gap-2 rounded-[10px] px-3 py-2"
              style={{
                background: "var(--bg-subtle)",
                border: "0.5px solid var(--edge-hairline)",
                fontSize: 12,
                color: "var(--status-danger)",
              }}
            >
              <span>{wallError}</span>
              <button type="button" onClick={() => setWallError(null)} className="border-0 bg-transparent p-0 cursor-pointer">
                <X size={13} />
              </button>
            </div>
          ) : null}
          {navFilter.kind === "trash" ? (
            <div data-trash-page className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-[12px]" style={{ border: "0.5px solid var(--edge-hairline)", background: "var(--bg-canvas)" }}>
              <TrashView onRestored={() => void refreshSnapshot()} />
            </div>
          ) : browseLoc ? (
            <UnifiedBrowser
              loc={browseLoc}
              docs={snapshot.docs}
              mountedFolders={snapshot.mountedFolders}
              loaders={defaultUnifiedLoaders}
              onNavigate={navigateTo}
              onOpenLocalFile={(folderId, node) => {
                const mf = snapshot.mountedFolders.find((f) => f.id === folderId);
                openLocalFileInWorkspace({ folderId, folderName: mf?.name ?? "", node });
              }}
              onOpenDoc={(docId) => {
                const d = snapshot.docs.find((x) => x.id === docId);
                if (d) onOpenDoc(d);
              }}
              onOpenInIde={(folderId) => {
                const mf = snapshot.mountedFolders.find((f) => f.id === folderId);
                if (mf) onOpenFolder(mf);
              }}
            />
          ) : docs.length === 0 && folders.length === 0 ? (
            <EmptyState
              icon={<FileText size={24} strokeWidth={1.6} />}
              title="还没有文档或代码目录"
              body="新建一份文档或表格，或者把本地代码目录挂进来，随时在右侧召唤群聊或 Bot 一起改。"
              action={
                <Button size="sm" variant="primary" onClick={() => void handleQuickCreate("doc")}>
                  <Plus size={14} /> 新建第一份文档
                </Button>
              }
            />
          ) : viewMode === "list" ? (
            <div
              className="min-h-0 flex-1 overflow-hidden rounded-[12px]"
              style={{ border: "0.5px solid var(--edge-hairline)", background: "var(--bg-canvas)" }}
            >
              <FileListView
                rows={listRows}
                selectedIds={selectedRowIds}
                onSelectionChange={handleListSelection}
                sort={sortSpec}
                onSortChange={setSortSpec}
                onActivate={activateRow}
                onQuickLook={activateRow}
                onDelete={(ids) => {
                  handleListSelection(new Set(ids));
                  setBatchConfirmDelete(true);
                }}
                onRename={(row) => {
                  const d = rowDoc(row);
                  if (d && !isDocSharedWithMe(d, localNodeId)) startInlineRename(d);
                }}
                renderName={(row) => {
                  const d = rowDoc(row);
                  if (!d || renamingDocId !== d.id) return null;
                  return (
                    <input
                      autoFocus
                      value={renameDraft}
                      onChange={(e) => setRenameDraft(e.target.value)}
                      onClick={(e) => e.stopPropagation()}
                      onBlur={() => void commitInlineRename(d)}
                      onKeyDown={(e) => {
                        e.stopPropagation();
                        if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                          e.preventDefault();
                          void commitInlineRename(d);
                        } else if (e.key === "Escape") {
                          e.preventDefault();
                          setRenamingDocId(null);
                        }
                      }}
                      className="min-w-0 flex-1 rounded-[6px] px-1.5 outline-none"
                      style={{ fontSize: 13, color: "var(--ink-primary)", background: "var(--bg-subtle)", border: "0.5px solid var(--ink-primary)" }}
                    />
                  );
                }}
                renderMeta={(row) => {
                  if (row.source === "mounted") return "本机目录";
                  const d = rowDoc(row);
                  if (!d) return null;
                  const badge = resolveDocAccessBadge(d, snapshot.me, snapshot.projects, localNodeId);
                  return badge.roleLabel ? `${badge.label} · ${badge.roleLabel}` : badge.label;
                }}
                renderSubtitle={(row) => {
                  if (!q || !row.docId) return null;
                  const snippet = ftsSnippets.get(row.docId);
                  const d = rowDoc(row);
                  const hint = snippet ? stripSnippetMarkup(snippet) : d ? getFolderPathLabel(d) : null;
                  if (!hint) return null;
                  return (
                    <div data-search-snippet className="truncate" style={{ fontSize: 11, lineHeight: "13px", color: "var(--ink-muted)" }}>
                      {hint}
                    </div>
                  );
                }}
                renderActions={(row) => {
                  const d = rowDoc(row);
                  if (!d || isFolderDoc(d)) return null;
                  const iconBtn = "inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded-full border-0";
                  const iconStyle = { background: "var(--bg-elevated)", color: "var(--ink-secondary)", boxShadow: "inset 0 0 0 0.5px var(--edge-hairline)" };
                  return (
                    <span className="flex items-center gap-1" onClick={(e) => e.stopPropagation()}>
                      <button type="button" title="加入 AI 上下文" aria-label={`把 ${d.title} 加入 AI 上下文`} className={iconBtn} style={iconStyle} onClick={() => { void deliverToAi([row], "context").then((r) => showToast(!r.ok ? "无法加入 AI 上下文" : r.via === "chat" ? "已把文件胶囊发给 AI" : "已生成文件胶囊，选择对话后发送")); }}>
                        <Sparkles size={11.5} />
                      </button>
                      <button type="button" title="版本历史" aria-label={`${d.title} 的版本历史`} className={iconBtn} style={iconStyle} onClick={() => setVersionDocId(d.id)}>
                        <History size={11.5} />
                      </button>
                      <button type="button" title="复制" aria-label={`复制 ${d.title}`} className={iconBtn} style={iconStyle} onClick={() => void handleQuickCopyDoc(d)}>
                        {copiedDocId === d.id ? <Check size={11.5} /> : <Copy size={11.5} />}
                      </button>
                    </span>
                  );
                }}
                onRowDragStart={(row, e) => {
                  if (!row.docId) {
                    e.preventDefault();
                    return;
                  }
                  const idsToDrag = selectedIds.has(row.docId) ? Array.from(selectedIds) : [row.docId];
                  e.dataTransfer.setData(DOC_DRAG_MIME, JSON.stringify(idsToDrag));
                  e.dataTransfer.effectAllowed = "move";
                  setDraggingDocIds(idsToDrag);
                }}
                onRowDragEnd={() => {
                  setDraggingDocIds(null);
                  setDragOverFolderId(null);
                }}
                onFolderDragOver={(row, e) => {
                  if (row.docId) handleFolderDropTargetDragOver(e, row.docId);
                }}
                onFolderDrop={(row, e) => {
                  if (row.docId) handleFolderDropTargetDrop(e, row.docId);
                }}
                dropTargetId={dragOverFolderId ? `doc:${dragOverFolderId}` : null}
              />
            </div>
          ) : (
            <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4">
            {docs.map((doc) => {
              const Icon = KIND_ICON[doc.kind] ?? FileText;
              const isFolder = isFolderDoc(doc);
              const folderChildren = isFolder ? (childrenByParentId.get(doc.id) ?? []) : [];
              const isFolderDropTarget = isFolder && dragOverFolderId === doc.id;
              const folderPathHint = q ? getFolderPathLabel(doc) : null;
              const proj = snapshot.projects.find((p) => p.id === doc.projectId);
              const ownership = resolveDocAccessBadge(doc, snapshot.me, snapshot.projects, localNodeId);
              const isRemoteDoc = ownership.isRemote;
              const docCategory = ((doc as DocWithCategory).category ?? "").trim() || null;
              const isCategoryMenuOpen = categoryMenuDocId === doc.id;
              const isSelected = selectedIds.has(doc.id);
              const isRenaming = renamingDocId === doc.id;
              const isDraggingThis = draggingDocIds?.includes(doc.id) ?? false;
              const showCheckbox = multiSelectMode || selectedIds.size > 0;
              return (
                <div
                  key={doc.id}
                  draggable={!isRenaming}
                  onDragStart={(e) => {
                    if (isRenaming) {
                      e.preventDefault();
                      return;
                    }
                    const idsToDrag = selectedIds.has(doc.id) ? Array.from(selectedIds) : [doc.id];
                    e.dataTransfer.setData(DOC_DRAG_MIME, JSON.stringify(idsToDrag));
                    e.dataTransfer.effectAllowed = "move";
                    setDraggingDocIds(idsToDrag);
                  }}
                  onDragEnd={() => {
                    setDraggingDocIds(null);
                    setDragOverCategory(null);
                    setDragOverFolderId(null);
                  }}
                  onDragOver={isFolder ? (e) => handleFolderDropTargetDragOver(e, doc.id) : undefined}
                  onDragLeave={isFolder ? (e) => handleFolderDropTargetDragLeave(e, doc.id) : undefined}
                  onDrop={isFolder ? (e) => handleFolderDropTargetDrop(e, doc.id) : undefined}
                  onClick={(e) => handleCardClick(e, doc)}
                  role="button"
                  tabIndex={0}
                  onKeyDown={(e) => {
                    if (isRenaming) return;
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      if (multiSelectMode) toggleDocSelection(doc.id, false);
                      else if (isFolder) {
                        clearSelection();
                        setCurrentFolderId(doc.id);
                      } else {
                        onOpenDoc(doc);
                      }
                    }
                  }}
                  className={cn(
                    "group tp-press relative flex flex-col rounded-[18px] text-left transition-all duration-150 hover:-translate-y-[1px] hover:shadow-[var(--shadow-float)] cursor-pointer",
                    isCategoryMenuOpen && "z-30",
                    isDraggingThis && "opacity-55",
                  )}
                  style={{
                    background: "var(--bg-elevated)",
                    border: isFolderDropTarget
                      ? "1.5px solid var(--ink-primary)"
                      : isSelected
                        ? "1.5px solid var(--ink-primary)"
                        : "0.5px solid var(--edge-hairline)",
                    boxShadow: isFolderDropTarget
                      ? "0 0 0 3px color-mix(in srgb, var(--ink-primary) 24%, transparent), var(--shadow-float)"
                      : isSelected
                        ? "0 0 0 2px color-mix(in srgb, var(--ink-primary) 16%, transparent)"
                        : "0 1px 2px rgba(15, 23, 42, 0.04)",
                    transform: isFolderDropTarget ? "scale(1.02)" : undefined,
                  }}
                >
                  {/* Top-left multi-select checkbox */}
                  <button
                    type="button"
                    aria-label={isSelected ? `取消选择 ${doc.title}` : `选择 ${doc.title}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      toggleDocSelection(doc.id, e.shiftKey);
                    }}
                    className={cn(
                      "absolute top-2.5 left-2.5 z-20 flex h-5 w-5 items-center justify-center rounded-[6px] transition-all cursor-pointer",
                      showCheckbox || isSelected
                        ? "opacity-100"
                        : "opacity-0 group-hover:opacity-100 focus-visible:opacity-100",
                    )}
                    style={{
                      background: isSelected ? "var(--accent)" : "var(--bg-elevated)",
                      border: isSelected ? "1px solid var(--ink-primary)" : "1px solid var(--edge-strong)",
                      color: "var(--accent-ink)",
                      boxShadow: "var(--shadow-xs)",
                    }}
                  >
                    {isSelected ? <Check size={12} strokeWidth={2.6} /> : null}
                  </button>

                  {confirmTarget?.kind === "doc" && confirmTarget.id === doc.id ? (
                    <div
                      className="absolute top-2 right-2 z-20 flex items-center gap-1 rounded-full px-1.5 py-1"
                      style={{
                        background: "var(--bg-elevated)",
                        border: "0.5px solid var(--edge-hairline)",
                        boxShadow: "var(--shadow-sm)",
                      }}
                      onClick={(e) => e.stopPropagation()}
                    >
                      <button
                        type="button"
                        onClick={() => void handleDeleteDocCard(doc)}
                        className="rounded-full px-2 py-0.5 text-[10.5px] font-medium text-white cursor-pointer border-0"
                        style={{ background: "var(--status-danger)" }}
                      >
                        {isFolder && folderChildren.length > 0
                          ? `删除（保留 ${folderChildren.length} 项）`
                          : "确认删除"}
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmTarget(null)}
                        className="rounded-full px-1.5 py-0.5 text-[10.5px] cursor-pointer border-0 bg-transparent hover:bg-black/5"
                        style={{ color: "var(--ink-secondary)" }}
                      >
                        取消
                      </button>
                    </div>
                  ) : (
                    <div
                      className={cn(
                        "absolute top-2 right-2 z-20 flex items-center gap-0.5 rounded-full p-0.5 transition-opacity",
                        copiedDocId === doc.id ? "opacity-100" : "opacity-0 group-hover:opacity-100 focus-within:opacity-100",
                      )}
                      style={{
                        background: "color-mix(in srgb, var(--bg-elevated) 94%, transparent)",
                        border: "0.5px solid var(--edge-hairline)",
                        boxShadow: "var(--shadow-xs)",
                        backdropFilter: "blur(8px)",
                      }}
                      onClick={(e) => e.stopPropagation()}
                    >
                      {!isFolder ? (
                        <>
                          <button
                            type="button"
                            aria-label={`复制 ${doc.title}`}
                            title={copiedDocId === doc.id ? "已复制，可直接 ⌘V 粘贴" : "复制文件（可直接 ⌘V 粘贴）"}
                            onClick={() => void handleQuickCopyDoc(doc)}
                            className="inline-flex h-6 items-center gap-1 rounded-full border-0 bg-transparent px-1.5 text-[10.5px] font-medium transition-colors hover:bg-[var(--bg-hover)] cursor-pointer"
                            style={{
                              color: copiedDocId === doc.id ? "var(--status-online)" : "var(--ink-primary)",
                            }}
                          >
                            {copiedDocId === doc.id ? <Check size={11} strokeWidth={2.2} /> : <Copy size={11} />}
                            <span>{copiedDocId === doc.id ? "已复制" : "复制"}</span>
                          </button>
                          <button
                            type="button"
                            aria-label={`转发 ${doc.title}`}
                            title="转发到聊天"
                            onClick={() => handleQuickForwardDoc(doc)}
                            className="inline-flex h-6 w-6 items-center justify-center rounded-full border-0 bg-transparent text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] cursor-pointer"
                          >
                            <Forward size={11.5} />
                          </button>
                          <button
                            type="button"
                            aria-label={`导出 PDF ${doc.title}`}
                            title="导出 PDF"
                            onClick={() => handleQuickExportPdf(doc)}
                            className="inline-flex h-6 w-6 items-center justify-center rounded-full border-0 bg-transparent text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] cursor-pointer"
                          >
                            <FileDown size={11.5} />
                          </button>
                        </>
                      ) : null}
                      {!isRemoteDoc ? (
                        <button
                          type="button"
                          aria-label={`删除文档 ${doc.title}`}
                          title="删除文档"
                          onClick={() => setConfirmTarget({ kind: "doc", id: doc.id })}
                          className="inline-flex h-6 w-6 items-center justify-center rounded-full border-0 bg-transparent text-[var(--ink-secondary)] transition-colors hover:bg-red-500/10 hover:text-[var(--status-danger)] cursor-pointer"
                        >
                          <Trash2 size={11.5} />
                        </button>
                      ) : null}
                    </div>
                  )}
                  <div
                    className="relative flex h-[144px] w-full overflow-hidden rounded-t-[18px]"
                    style={{
                      background: "var(--bg-subtle)",
                      borderBottom: "0.5px solid var(--edge-hairline)",
                    }}
                  >
                    {isFolder ? (
                      <DocFolderThumbnail childDocs={folderChildren} isDropTarget={isFolderDropTarget} />
                    ) : (
                      <DocThumbnail doc={doc} />
                    )}
                    {!isFolder && doc.kind !== "pdf" && !isFileDoc(doc) ? (() => {
                      const visual = getFileTypeVisual(doc);
                      const BadgeIcon = visual.Icon;
                      return (
                        <span
                          className="pointer-events-none absolute right-2.5 bottom-2 inline-flex items-center gap-1 rounded-full px-2 py-0.5"
                          style={{
                            background: "var(--bg-elevated)",
                            border: "0.5px solid var(--edge-hairline)",
                            boxShadow: "var(--shadow-xs)",
                            fontSize: 10.5,
                            fontWeight: 500,
                            color: "var(--ink-secondary)",
                          }}
                        >
                          <BadgeIcon size={10.5} strokeWidth={1.85} style={{ color: visual.color }} />
                          {KIND_LABEL[doc.kind] ?? doc.kind}
                        </span>
                      );
                    })() : null}
                  </div>
                  <div className="flex flex-col gap-1.5 px-4 py-3">
                    <div className="flex items-center justify-between gap-1.5">
                      {isRenaming ? (
                        <input
                          autoFocus
                          value={renameDraft}
                          onChange={(e) => setRenameDraft(e.target.value)}
                          onClick={(e) => e.stopPropagation()}
                          onBlur={() => void commitInlineRename(doc)}
                          onKeyDown={(e) => {
                            e.stopPropagation();
                            if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                              e.preventDefault();
                              void commitInlineRename(doc);
                            } else if (e.key === "Escape") {
                              e.preventDefault();
                              setRenamingDocId(null);
                              setRenameDraft(doc.title);
                            }
                          }}
                          className="min-w-0 flex-1 rounded-[6px] px-1.5 py-0.5 outline-none"
                          style={{
                            fontSize: 13,
                            fontWeight: 600,
                            color: "var(--ink-primary)",
                            background: "var(--bg-subtle)",
                            border: "0.5px solid var(--ink-primary)",
                          }}
                        />
                      ) : (
                        <div className="flex min-w-0 flex-1 items-center gap-1">
                          <div
                            className="min-w-0 truncate"
                            style={{ fontSize: 13.5, fontWeight: 600, color: "var(--ink-primary)" }}
                            title={!isRemoteDoc ? `${doc.title}（双击重命名）` : doc.title}
                            onDoubleClick={(e) => {
                              if (isRemoteDoc) return;
                              e.stopPropagation();
                              startInlineRename(doc);
                            }}
                          >
                            {doc.title}
                          </div>
                          {!isRemoteDoc ? (
                            <button
                              type="button"
                              aria-label={`重命名 ${doc.title}`}
                              title="重命名"
                              onClick={(e) => {
                                e.stopPropagation();
                                startInlineRename(doc);
                              }}
                              className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-[5px] border-0 bg-transparent opacity-0 transition-opacity group-hover:opacity-100 hover:bg-[var(--bg-subtle)] cursor-pointer"
                              style={{ color: "var(--ink-muted)" }}
                            >
                              <Pencil size={10.5} strokeWidth={1.7} />
                            </button>
                          ) : null}
                        </div>
                      )}
                      <div
                        data-doc-category-popover
                        className="relative shrink-0"
                        onClick={(e) => e.stopPropagation()}
                      >
                        {docCategory ? (() => {
                          const catPalette = getCategoryPalette(docCategory);
                          return (
                            <button
                              type="button"
                              title={`分类：${docCategory}（点击更改）`}
                              onClick={() => {
                                setCategoryMenuDocId(isCategoryMenuOpen ? null : doc.id);
                                setPopoverNewCategory("");
                              }}
                              className="inline-flex max-w-[96px] items-center gap-1 rounded-full px-2 py-[1.5px] transition-all hover:brightness-95 cursor-pointer"
                              style={{
                                fontSize: 10,
                                fontWeight: 550,
                                background: catPalette.bg,
                                color: catPalette.text,
                                border: `0.5px solid ${catPalette.border}`,
                              }}
                            >
                              <span
                                className="h-1.5 w-1.5 shrink-0 rounded-full"
                                style={{ background: catPalette.dot }}
                              />
                              <span className="truncate">{docCategory}</span>
                            </button>
                          );
                        })() : !isRemoteDoc ? (
                          <button
                            type="button"
                            title="归类此文档"
                            onClick={() => {
                              setCategoryMenuDocId(isCategoryMenuOpen ? null : doc.id);
                              setPopoverNewCategory("");
                            }}
                            className={cn(
                              "inline-flex items-center gap-0.5 rounded-full px-1.5 py-[1px] transition-opacity hover:bg-[var(--bg-hover)] cursor-pointer",
                              isCategoryMenuOpen ? "opacity-100" : "opacity-0 group-hover:opacity-100 focus-visible:opacity-100",
                            )}
                            style={{
                              fontSize: 10,
                              fontWeight: 450,
                              background: "transparent",
                              color: "var(--ink-muted)",
                              border: "0.5px dashed var(--edge-strong)",
                            }}
                          >
                            <Tag size={9} />
                            <span>分类</span>
                          </button>
                        ) : null}

                        {isCategoryMenuOpen ? (
                          <div
                            className="tp-popover absolute right-0 bottom-full z-40 mb-1.5 w-[176px] p-1.5"
                            style={{ borderRadius: 12 }}
                          >
                            <div
                              className="px-2 py-1"
                              style={{ fontSize: 10.5, fontWeight: 500, color: "var(--ink-muted)" }}
                            >
                              选择文档分类
                            </div>
                            <div className="flex max-h-[168px] flex-col gap-0.5 overflow-y-auto">
                              {customCategories.map((cat) => {
                                const isCurrent = docCategory === cat;
                                const catPalette = getCategoryPalette(cat);
                                return (
                                  <button
                                    key={cat}
                                    type="button"
                                    disabled={assigningDocId === doc.id}
                                    onClick={() => void handleAssignDocCategory(doc.id, cat)}
                                    className="flex w-full items-center justify-between gap-2 rounded-[7px] border-0 bg-transparent px-2 py-1.5 text-left transition-colors hover:bg-[var(--bg-hover)] cursor-pointer"
                                    style={{
                                      fontSize: 12,
                                      fontWeight: isCurrent ? 600 : 400,
                                      color: "var(--ink-primary)",
                                    }}
                                  >
                                    <span className="flex min-w-0 items-center gap-1.5">
                                      <span
                                        className="h-1.5 w-1.5 shrink-0 rounded-full"
                                        style={{ background: catPalette.dot }}
                                      />
                                      <span className="truncate">{cat}</span>
                                    </span>
                                    {isCurrent ? <Check size={11.5} className="shrink-0" /> : null}
                                  </button>
                                );
                              })}
                              {customCategories.length === 0 ? (
                                <div className="px-2 py-1" style={{ fontSize: 11, color: "var(--ink-muted)" }}>
                                  暂无类别，在下方新建
                                </div>
                              ) : null}
                            </div>
                            {docCategory ? (
                              <>
                                <div className="my-1" style={{ borderTop: "0.5px solid var(--edge-hairline)" }} />
                                <button
                                  type="button"
                                  disabled={assigningDocId === doc.id}
                                  onClick={() => void handleAssignDocCategory(doc.id, null)}
                                  className="flex w-full items-center gap-1.5 rounded-[7px] border-0 bg-transparent px-2 py-1.5 text-left transition-colors hover:bg-[var(--bg-hover)] cursor-pointer"
                                  style={{ fontSize: 11.5, color: "var(--ink-tertiary)" }}
                                >
                                  <X size={11} />
                                  <span>取消分类</span>
                                </button>
                              </>
                            ) : null}
                            <div className="my-1" style={{ borderTop: "0.5px solid var(--edge-hairline)" }} />
                            <div className="flex items-center gap-1 px-1 py-0.5">
                              <input
                                value={popoverNewCategory}
                                onChange={(e) => setPopoverNewCategory(e.target.value)}
                                onKeyDown={(e) => {
                                  if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                                    e.preventDefault();
                                    void handleCreateAndAssignCategory(doc.id);
                                  }
                                }}
                                placeholder="新建并归类…"
                                className="min-w-0 flex-1 rounded-[6px] px-1.5 py-1 outline-none"
                                style={{
                                  fontSize: 11.5,
                                  background: "var(--bg-subtle)",
                                  border: "0.5px solid var(--edge-hairline)",
                                  color: "var(--ink-primary)",
                                }}
                              />
                              <button
                                type="button"
                                disabled={!popoverNewCategory.trim() || assigningDocId === doc.id}
                                onClick={() => void handleCreateAndAssignCategory(doc.id)}
                                className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-[6px] border-0 cursor-pointer disabled:opacity-40"
                                style={{
                                  background: "var(--ink-primary)",
                                  color: "var(--bg-canvas)",
                                }}
                              >
                                <Plus size={11} />
                              </button>
                            </div>
                          </div>
                        ) : null}
                      </div>
                    </div>
                    {folderPathHint ? (
                      <div
                        className="flex items-center gap-1 truncate text-[10.5px]"
                        style={{ color: "var(--ink-tertiary)" }}
                        title={`所在文件夹：${folderPathHint}`}
                      >
                        <Folder size={10} className="shrink-0 opacity-75" />
                        <span className="truncate">{folderPathHint}</span>
                      </div>
                    ) : null}
                    <div className="flex items-center gap-1.5" style={{ fontSize: 11.5, color: "var(--ink-tertiary)" }}>
                      <span className="inline-flex items-center gap-1 truncate">
                        {doc.visibility === "shared" || isRemoteDoc ? <Globe size={11} /> : <Lock size={11} />}
                        {proj ? proj.name : ownership.label}
                      </span>
                      {ownership.roleLabel ? (
                        <>
                          <span>·</span>
                          <span className="shrink-0" style={{ color: "var(--ink-secondary)", fontWeight: 500 }}>
                            {ownership.roleLabel}
                          </span>
                        </>
                      ) : proj ? (
                        <>
                          <span>·</span>
                          <span className="truncate">{ownership.label}</span>
                        </>
                      ) : null}
                      <span>·</span>
                      <span className="tp-tabular shrink-0">{fmtTime(doc.updatedAt)}</span>
                    </div>
                  </div>
                </div>
              );
            })}

            {folders.map((folder) => (
              <div
                key={folder.id}
                onClick={() => setBrowseLoc({ kind: "mounted", folderId: folder.id, path: "" })}
                role="button"
                tabIndex={0}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    setBrowseLoc({ kind: "mounted", folderId: folder.id, path: "" });
                  }
                }}
                className="group tp-press relative flex flex-col overflow-hidden rounded-[18px] text-left transition-shadow hover:shadow-[var(--shadow-float)] cursor-pointer"
                style={{ background: "var(--bg-elevated)", border: "0.5px solid var(--edge-hairline)" }}
              >
                {confirmTarget?.kind === "folder" && confirmTarget.id === folder.id ? (
                  <div
                    className="absolute top-2 right-2 z-20 flex items-center gap-1 rounded-full px-1.5 py-1"
                    style={{
                      background: "var(--bg-elevated)",
                      border: "0.5px solid var(--edge-hairline)",
                      boxShadow: "var(--shadow-sm)",
                    }}
                    onClick={(e) => e.stopPropagation()}
                  >
                    <button
                      type="button"
                      onClick={() => void handleUnmountFolderCard(folder)}
                      className="rounded-full px-2 py-0.5 text-[10.5px] font-medium text-white cursor-pointer border-0"
                      style={{ background: "var(--status-danger)" }}
                    >
                      取消挂载
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmTarget(null)}
                      className="rounded-full px-1.5 py-0.5 text-[10.5px] cursor-pointer border-0 bg-transparent hover:bg-black/5"
                      style={{ color: "var(--ink-secondary)" }}
                    >
                      取消
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    aria-label={`取消挂载 ${folder.name}`}
                    title="取消挂载"
                    onClick={(e) => {
                      e.stopPropagation();
                      setConfirmTarget({ kind: "folder", id: folder.id });
                    }}
                    className="absolute top-2.5 right-2.5 z-10 hidden h-6 w-6 items-center justify-center rounded-full border-0 transition-opacity group-hover:inline-flex cursor-pointer"
                    style={{
                      background: "var(--bg-elevated)",
                      border: "0.5px solid var(--edge-hairline)",
                      color: "var(--ink-secondary)",
                      boxShadow: "var(--shadow-xs)",
                    }}
                  >
                    <X size={11.5} />
                  </button>
                )}
                <div
                  className="relative flex h-[144px] w-full overflow-hidden"
                  style={{ background: "var(--bg-subtle)", borderBottom: "0.5px solid var(--edge-hairline)" }}
                >
                  <FolderThumbnail folder={folder} />
                  <span
                    className="pointer-events-none absolute right-2.5 bottom-2 inline-flex items-center gap-1 rounded-full px-2 py-0.5"
                    style={{
                      background: "var(--bg-elevated)",
                      border: "0.5px solid var(--edge-hairline)",
                      boxShadow: "var(--shadow-xs)",
                      fontSize: 10.5,
                      fontWeight: 500,
                      color: "var(--ink-secondary)",
                    }}
                  >
                    <FolderGit2 size={10.5} strokeWidth={1.7} />
                    本地代码
                  </span>
                </div>
                <div className="flex flex-col gap-1.5 px-4 py-3">
                  <div className="truncate" style={{ fontSize: 13.5, fontWeight: 600, color: "var(--ink-primary)" }}>
                    {folder.name}
                  </div>
                  <div className="font-mono-code truncate" style={{ fontSize: 11.5, color: "var(--ink-tertiary)" }}>
                    {folder.rootPath}
                  </div>
                </div>
              </div>
            ))}
          </div>
          )}
        </div>
      </div>

      {/* Floating Bottom Multi-Select Action Bar (list view: only for real multi-selection or a pending delete) */}
      {selectedIds.size > 0 &&
      (viewMode === "grid" || multiSelectMode || selectedIds.size > 1 || batchConfirmDelete) ? (
        <div
          data-batch-bar
          className="absolute bottom-5 left-1/2 z-40 flex w-max max-w-[calc(100%-24px)] -translate-x-1/2 flex-wrap items-center justify-center gap-2 px-3.5 py-2 [&_button]:whitespace-nowrap"
          style={{
            borderRadius: 22,
            background: "color-mix(in srgb, var(--bg-elevated) 95%, transparent)",
            border: "0.5px solid var(--edge-strong)",
            boxShadow: "var(--shadow-float)",
            backdropFilter: "blur(12px)",
          }}
        >
          <span
            className="tp-tabular shrink-0 pl-1"
            style={{ fontSize: 12.5, fontWeight: 600, color: "var(--ink-primary)" }}
          >
            已选 {selectedIds.size} 项
          </span>

          <span className="h-3.5 w-[0.5px] shrink-0" style={{ background: "var(--edge-hairline)" }} />

          <button
            type="button"
            disabled={batchBusy}
            onClick={() => {
              if (selectedIds.size >= docs.length) {
                clearSelection();
              } else {
                setSelectedIds(new Set(docs.map((d) => d.id)));
              }
            }}
            className="tp-press inline-flex h-7 shrink-0 cursor-pointer items-center rounded-full border-0 bg-transparent px-2.5 transition-colors hover:bg-[var(--bg-subtle)]"
            style={{ fontSize: 12, fontWeight: 500, color: "var(--ink-secondary)" }}
          >
            {selectedIds.size >= docs.length ? "取消全选" : "全选"}
          </button>

          <span className="h-3.5 w-[0.5px] shrink-0" style={{ background: "var(--edge-hairline)" }} />
          <FileAiActions
            rows={selectedRows}
            rawUrl={selectedDocs.length === 1 ? ((selectedDocs[0] as DocItemWithFile).fileUrl ?? undefined) : undefined}
            projectId={navFilter.kind === "project" ? navFilter.projectId : null}
            onNotice={showToast}
            onImported={() => void refreshSnapshot()}
          />
          <button
            type="button"
            data-action="open-rename"
            disabled={batchBusy || selectedDocs.length === 0}
            onClick={() => setRenameReviewOpen(true)}
            className="tp-press inline-flex h-7 shrink-0 cursor-pointer items-center gap-1 rounded-full border-0 bg-transparent px-2.5 transition-colors hover:bg-[var(--bg-subtle)]"
            style={{ fontSize: 12, fontWeight: 500, color: "var(--ink-secondary)" }}
          >
            <Wand2 size={13} strokeWidth={1.7} /> 整理命名
          </button>
          <button
            type="button"
            data-action="open-batch-share"
            disabled={batchBusy || selectedDocs.length === 0}
            onClick={() => setBatchShareOpen(true)}
            className="tp-press inline-flex h-7 shrink-0 cursor-pointer items-center gap-1 rounded-full border-0 bg-transparent px-2.5 transition-colors hover:bg-[var(--bg-subtle)]"
            style={{ fontSize: 12, fontWeight: 500, color: "var(--ink-secondary)" }}
          >
            <Users size={13} strokeWidth={1.7} /> 批量共享
          </button>

          <button
            type="button"
            disabled={batchBusy}
            onClick={() => {
              clearSelection();
              setMultiSelectMode(false);
            }}
            className="tp-press inline-flex h-7 shrink-0 cursor-pointer items-center rounded-full border-0 bg-transparent px-2.5 transition-colors hover:bg-[var(--bg-subtle)]"
            style={{ fontSize: 12, fontWeight: 450, color: "var(--ink-tertiary)" }}
          >
            取消选择
          </button>

          <button
            type="button"
            disabled={batchBusy}
            onClick={() => void handleBatchCopy()}
            title="复制全部选中文件到系统剪贴板（可直接 ⌘V 粘贴）"
            className="tp-press inline-flex h-7 shrink-0 cursor-pointer items-center gap-1 rounded-full border-0 px-3 transition-opacity hover:opacity-90 disabled:opacity-50"
            style={{
              background: "var(--ink-primary)",
              color: "var(--bg-canvas)",
              fontSize: 12,
              fontWeight: 500,
            }}
          >
            <Copy size={12.5} strokeWidth={1.85} />
            <span>批量复制</span>
          </button>

          <button
            type="button"
            disabled={batchBusy}
            onClick={handleBatchForward}
            title="转发选中文档"
            className="tp-press inline-flex h-7 shrink-0 cursor-pointer items-center gap-1 rounded-full px-2.5 transition-colors hover:bg-[var(--bg-hover)] disabled:opacity-50"
            style={{
              background: "var(--bg-subtle)",
              border: "0.5px solid var(--edge-hairline)",
              fontSize: 12,
              fontWeight: 500,
              color: "var(--ink-primary)",
            }}
          >
            <Forward size={12.5} strokeWidth={1.75} />
            <span>转发</span>
          </button>

          <div data-batch-folder-popover className="relative">
            <button
              type="button"
              disabled={batchBusy}
              onClick={() => {
                setBatchConfirmDelete(false);
                setBatchCategoryMenuOpen(false);
                setBatchFolderMenuOpen((v) => !v);
              }}
              className="tp-press inline-flex h-7 shrink-0 cursor-pointer items-center gap-1 rounded-full px-3 transition-colors hover:bg-[var(--bg-hover)]"
              style={{
                background: "var(--bg-subtle)",
                border: "0.5px solid var(--edge-hairline)",
                fontSize: 12,
                fontWeight: 500,
                color: "var(--ink-primary)",
              }}
            >
              <Folder size={13} strokeWidth={1.7} />
              <span>移动到文件夹</span>
              <ChevronDown size={12} className="opacity-70" />
            </button>

            {batchFolderMenuOpen ? (
              <div
                className="tp-popover absolute right-0 bottom-full z-50 mb-2 w-[216px] p-1.5"
                style={{ borderRadius: 12 }}
              >
                <div className="px-2 py-1" style={{ fontSize: 10.5, fontWeight: 500, color: "var(--ink-muted)" }}>
                  移动 {selectedIds.size} 项到文件夹
                </div>
                <button
                  type="button"
                  disabled={batchBusy}
                  onClick={() => void handleBatchMoveFolder(Array.from(selectedIds), null)}
                  className="flex w-full items-center gap-2 rounded-[7px] border-0 bg-transparent px-2 py-1.5 text-left transition-colors hover:bg-[var(--bg-hover)] cursor-pointer"
                  style={{ fontSize: 12, color: "var(--ink-primary)" }}
                >
                  <Home size={11.5} className="shrink-0 opacity-70" />
                  <span className="truncate font-medium">根目录（全部文件）</span>
                </button>
                {(() => {
                  const blocked = getDescendantIds(selectedIds);
                  const eligible = allFolderOptions.filter((opt) => !blocked.has(opt.id));
                  if (eligible.length === 0) {
                    return (
                      <div className="px-2 py-1.5" style={{ fontSize: 11, color: "var(--ink-muted)" }}>
                        暂无其他可选文件夹
                      </div>
                    );
                  }
                  return (
                    <>
                      <div className="my-1" style={{ borderTop: "0.5px solid var(--edge-hairline)" }} />
                      <div className="flex max-h-[196px] flex-col gap-0.5 overflow-y-auto">
                        {eligible.map((opt) => (
                          <button
                            key={opt.id}
                            type="button"
                            disabled={batchBusy}
                            onClick={() => void handleBatchMoveFolder(Array.from(selectedIds), opt.id)}
                            title={opt.pathLabel}
                            className="flex w-full items-center gap-1.5 rounded-[7px] border-0 bg-transparent py-1.5 pr-2 text-left transition-colors hover:bg-[var(--bg-hover)] cursor-pointer"
                            style={{
                              paddingLeft: `${8 + Math.min(opt.depth, 4) * 12}px`,
                              fontSize: 12,
                              color: "var(--ink-primary)",
                            }}
                          >
                            <Folder size={11.5} className="shrink-0 opacity-70" />
                            <span className="truncate">{opt.title}</span>
                          </button>
                        ))}
                      </div>
                    </>
                  );
                })()}
              </div>
            ) : null}
          </div>

          <div data-batch-category-popover className="relative">
            <button
              type="button"
              disabled={batchBusy}
              onClick={() => {
                setBatchConfirmDelete(false);
                setBatchFolderMenuOpen(false);
                setBatchCategoryMenuOpen((v) => !v);
              }}
              className="tp-press inline-flex h-7 shrink-0 cursor-pointer items-center gap-1 rounded-full px-3 transition-colors hover:bg-[var(--bg-hover)]"
              style={{
                background: "var(--bg-subtle)",
                border: "0.5px solid var(--edge-hairline)",
                fontSize: 12,
                fontWeight: 500,
                color: "var(--ink-primary)",
              }}
            >
              <FolderInput size={13} strokeWidth={1.7} />
              <span>移动到类别</span>
              <ChevronDown size={12} className="opacity-70" />
            </button>

            {batchCategoryMenuOpen ? (
              <div
                className="tp-popover absolute right-0 bottom-full z-50 mb-2 w-[184px] p-1.5"
                style={{ borderRadius: 12 }}
              >
                <div className="px-2 py-1" style={{ fontSize: 10.5, fontWeight: 500, color: "var(--ink-muted)" }}>
                  移动 {selectedIds.size} 项到类别
                </div>
                <div className="flex max-h-[180px] flex-col gap-0.5 overflow-y-auto">
                  {customCategories.map((cat) => (
                    <button
                      key={cat}
                      type="button"
                      disabled={batchBusy}
                      onClick={() => void handleBatchMoveCategory(Array.from(selectedIds), cat)}
                      className="flex w-full items-center gap-2 rounded-[7px] border-0 bg-transparent px-2 py-1.5 text-left transition-colors hover:bg-[var(--bg-hover)] cursor-pointer"
                      style={{ fontSize: 12, color: "var(--ink-primary)" }}
                    >
                      <Tag size={11} className="shrink-0 opacity-65" />
                      <span className="truncate">{cat}</span>
                    </button>
                  ))}
                  {customCategories.length === 0 ? (
                    <div className="px-2 py-1.5" style={{ fontSize: 11, color: "var(--ink-muted)" }}>
                      暂无自定义类别
                    </div>
                  ) : null}
                </div>
                <div className="my-1" style={{ borderTop: "0.5px solid var(--edge-hairline)" }} />
                <button
                  type="button"
                  disabled={batchBusy}
                  onClick={() => void handleBatchMoveCategory(Array.from(selectedIds), null)}
                  className="flex w-full items-center gap-1.5 rounded-[7px] border-0 bg-transparent px-2 py-1.5 text-left transition-colors hover:bg-[var(--bg-hover)] cursor-pointer"
                  style={{ fontSize: 11.5, color: "var(--ink-tertiary)" }}
                >
                  <X size={11} />
                  <span>取消分类</span>
                </button>
              </div>
            ) : null}
          </div>

          {batchConfirmDelete ? (
            <div className="flex items-center gap-1">
              <button
                type="button"
                disabled={batchBusy}
                onClick={() => void handleBatchDelete()}
                className="tp-press inline-flex h-7 shrink-0 cursor-pointer items-center gap-1 rounded-full border-0 px-3 text-[12px] font-medium text-white"
                style={{ background: "var(--status-danger)" }}
              >
                {batchBusy ? <Loader2 size={12} className="animate-spin" /> : null}
                <span>
                  {Array.from(selectedIds).some((id) => {
                    const d = docById.get(id);
                    return Boolean(d && isFolderDoc(d) && (childrenByParentId.get(d.id)?.length ?? 0) > 0);
                  })
                    ? `确认删除 ${selectedIds.size} 项（子项保留）`
                    : `确认删除 ${selectedIds.size} 项`}
                </span>
              </button>
              <button
                type="button"
                disabled={batchBusy}
                onClick={() => setBatchConfirmDelete(false)}
                className="inline-flex h-7 shrink-0 cursor-pointer items-center rounded-full border-0 bg-transparent px-2 text-[12px] hover:bg-[var(--bg-subtle)]"
                style={{ color: "var(--ink-secondary)" }}
              >
                取消
              </button>
            </div>
          ) : (
            <button
              type="button"
              disabled={batchBusy}
              onClick={() => {
                setBatchCategoryMenuOpen(false);
                setBatchFolderMenuOpen(false);
                setBatchConfirmDelete(true);
              }}
              className="tp-press inline-flex h-7 shrink-0 cursor-pointer items-center gap-1 rounded-full border-0 bg-transparent px-2.5 transition-colors hover:bg-red-500/10"
              style={{ fontSize: 12, fontWeight: 500, color: "var(--status-danger)" }}
            >
              <Trash2 size={12.5} strokeWidth={1.75} />
              <span>批量删除</span>
            </button>
          )}
        </div>
      ) : null}

      {/* Brief Toast Feedback */}
      {wallToast ? (
        <div
          className="pointer-events-none absolute top-4 left-1/2 z-50 flex -translate-x-1/2 items-center gap-1.5 rounded-full px-3.5 py-1.5"
          style={{
            background: "var(--ink-primary)",
            color: "var(--bg-canvas)",
            boxShadow: "var(--shadow-float)",
            fontSize: 12,
            fontWeight: 500,
          }}
        >
          <Check size={13} strokeWidth={2.2} />
          <span>{wallToast}</span>
        </div>
      ) : null}

      <Modal
        open={mountModal}
        onClose={() => {
          setMountModal(false);
          setMountError(null);
        }}
        title="挂载本地文件夹"
        subtitle="当前环境不支持系统目录选择器，请手动填写本地绝对路径。"
        footer={
          <>
            <Button
              variant="ghost"
              disabled={mounting}
              onClick={() => {
                setMountModal(false);
                setMountError(null);
              }}
            >
              取消
            </Button>
            <Button
              variant="primary"
              disabled={mounting || !mountPath.trim()}
              onClick={async () => {
                const trimmedPath = mountPath.trim().replace(/\/+$/, "");
                if (!trimmedPath || mounting) return;
                setMounting(true);
                setMountError(null);
                try {
                  const ok = await desktopApi.mountFolder({
                    name: mountName.trim() || trimmedPath.split("/").filter(Boolean).pop() || "repo",
                    rootPath: trimmedPath,
                    projectId: navFilter.kind === "project" ? navFilter.projectId : null,
                  });
                  if (!ok) {
                    setMountError("挂载失败，请确认路径存在且本机服务正常运行");
                    return;
                  }
                  await refreshSnapshot();
                  setMountName("");
                  setMountPath("");
                  setMountModal(false);
                } finally {
                  setMounting(false);
                }
              }}
            >
              {mounting ? "挂载中…" : "挂载"}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-3">
          <input
            type="text"
            value={mountName}
            onChange={(e) => setMountName(e.target.value)}
            placeholder="显示名称（选填）"
            className="tp-input w-full"
          />
          <input
            type="text"
            value={mountPath}
            onChange={(e) => setMountPath(e.target.value)}
            placeholder="/Users/yourname/project"
            className="tp-input font-mono-code w-full"
          />
          {mountError ? (
            <div style={{ fontSize: 12, color: "var(--status-danger)" }}>{mountError}</div>
          ) : null}
        </div>
      </Modal>

      <ForwardMessageModal
        target={forwardTarget}
        onClose={() => setForwardTarget(null)}
      />

      <Modal
        open={renameReviewOpen}
        onClose={() => setRenameReviewOpen(false)}
        title="整理命名"
        subtitle="逐项确认后由服务端应用；AI 方案会作为待审阅项出现在这里"
      >
        {renameReviewOpen ? (
          <RenameReviewPanel
            rows={selectedRows}
            onDone={(res) => {
              setRenameReviewOpen(false);
              void refreshSnapshot();
              showToast(`已重命名 ${res.applied.length} 项${res.failed.length ? `，${res.failed.length} 项失败` : ""}`);
            }}
          />
        ) : null}
      </Modal>

      <BatchShareDialog
        open={batchShareOpen}
        docs={selectedDocs}
        friends={(snapshot as typeof snapshot & { friends?: Friend[] }).friends ?? []}
        projects={snapshot.projects}
        share={(docId, payload) => desktopApi.shareDoc(docId, payload)}
        onClose={() => setBatchShareOpen(false)}
        onDone={(summary) => {
          showToast(summary);
          void refreshSnapshot();
        }}
      />

      {versionDocId ? (
        <VersionsPopover
          docId={versionDocId}
          readOnly={(() => {
            const d = docById.get(versionDocId);
            return Boolean(d && isDocSharedWithMe(d, localNodeId));
          })()}
          onClose={() => setVersionDocId(null)}
          onRestored={() => void refreshSnapshot()}
        />
      ) : null}

      <UploadPanel
        items={uploadItems}
        onRetry={(id) => void uploadQueueRef.current?.retry(id).then(() => refreshSnapshot())}
        onDismiss={() => setUploadItems([])}
      />
    </div>
  );
}
