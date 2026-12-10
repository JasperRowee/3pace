/**
 * Track 9 file-type icon hues (DESIGN.md §4 anti-gray hierarchy): amber folders, distinct per-type icon hues.
 * Hues apply to the glyph only — rows, surfaces and text stay neutral tokens. No blue family (Swiss guard).
 */
import {
  File,
  FileArchive,
  FileAudio,
  FileCode2,
  FileImage,
  FileJson,
  FileSpreadsheet,
  FileText,
  FileVideo,
  Folder,
  FolderGit2,
  Presentation,
  type LucideIcon,
} from "lucide-react";
import type { FileRow } from "./vfs";

export interface FileTypeVisual {
  Icon: LucideIcon;
  color: string;
  label: string;
}

export function fileTypeVisual(row: Pick<FileRow, "isFolder" | "source" | "previewKind" | "ext" | "docKind">): FileTypeVisual {
  if (row.isFolder) {
    return row.source === "mounted"
      ? { Icon: FolderGit2, color: "#D97706", label: "本地目录" }
      : { Icon: Folder, color: "#D97706", label: "文件夹" };
  }
  if (row.docKind === "sheet") return { Icon: FileSpreadsheet, color: "#059669", label: "表格" };
  if (row.docKind === "slide") return { Icon: Presentation, color: "#EA580C", label: "幻灯片" };
  if (row.docKind === "doc") return { Icon: FileText, color: "var(--ink-secondary)", label: "文档" };
  if (row.docKind === "code") return { Icon: FileCode2, color: "#0D9488", label: "代码" };
  switch (row.previewKind) {
    case "pdf":
      return { Icon: FileText, color: "#E11D48", label: "PDF" };
    case "spreadsheet":
    case "csv":
      return { Icon: FileSpreadsheet, color: "#059669", label: (row.ext || "表格").toUpperCase() };
    case "office":
      return /^(pptx?|key)$/.test(row.ext)
        ? { Icon: Presentation, color: "#EA580C", label: row.ext.toUpperCase() }
        : { Icon: FileText, color: "var(--ink-secondary)", label: (row.ext || "Office").toUpperCase() };
    case "image":
      return { Icon: FileImage, color: "#DB2777", label: "图片" };
    case "video":
      return { Icon: FileVideo, color: "#9333EA", label: "视频" };
    case "audio":
      return { Icon: FileAudio, color: "#9333EA", label: "音频" };
    case "json":
      return { Icon: FileJson, color: "#0D9488", label: "JSON" };
    case "zip":
    case "tar":
      return { Icon: FileArchive, color: "#A16207", label: row.ext ? row.ext.toUpperCase() : "压缩包" };
    case "text":
      return { Icon: row.ext && !/^(txt|md|log)$/.test(row.ext) ? FileCode2 : FileText, color: row.ext && !/^(txt|md|log)$/.test(row.ext) ? "#0D9488" : "var(--ink-secondary)", label: row.ext ? row.ext.toUpperCase() : "文本" };
    default:
      return { Icon: File, color: "var(--ink-tertiary)", label: row.ext ? row.ext.toUpperCase() : "文件" };
  }
}
