import {
  canFileAccessManage,
  canFileAccessWrite,
  normalizeFileAccessLevel,
  type DocItem,
  type DocKind,
  type MountedFolder,
  type Project,
  type UserProfile,
} from "@3pace/shared";
import { Button, Modal, cn } from "@3pace/ui";
import {
  Check,
  ChevronDown,
  Clapperboard,
  FileCheck2,
  FileCode2,
  FileText,
  FolderGit2,
  Globe,
  Loader2,
  Lock,
  PenTool,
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
import { useEffect, useMemo, useRef, useState, type ChangeEvent, type DragEvent } from "react";
import { EmptyState } from "../../components/Page.tsx";
import { ProjectLogo } from "../../components/ProjectLogo.tsx";
import { desktopApi, normalizeNodeId } from "../../lib/api.ts";
import { useAppState } from "../../state/AppStateContext.tsx";
import { isDocSharedWithMe, type DocsNavFilter } from "./DocsLeftTree.tsx";
import {
  DOC_KIND_LABEL,
  computePdfTotals,
  formatMoney,
  formatPdfBytes,
  getDefaultDocCreatePayload,
  isDocVisibleInCategory,
  parseMediaStoryboard,
  parsePdfTemplateData,
  readFileAsBase64,
} from "./docTemplates.ts";

const API_ORIGIN =
  typeof window !== "undefined" && window.location.protocol === "file:" ? "http://127.0.0.1:19300" : "";

type OfficePillarFilter = "all" | "doc" | "sheet" | "pdf" | "pdf_template" | "code_slide" | "board" | "design" | "media";

const PILLAR_TABS: ReadonlyArray<{
  id: OfficePillarFilter;
  label: string;
  Icon: typeof FileText;
}> = [
  { id: "all", label: "全部", Icon: FileText },
  { id: "doc", label: "文档", Icon: FileText },
  { id: "sheet", label: "表格", Icon: Table2 },
  { id: "pdf", label: "PDF 文件", Icon: FileText },
  { id: "pdf_template", label: "PDF 模板", Icon: FileCheck2 },
  { id: "code_slide", label: "代码与演示", Icon: FileCode2 },
  { id: "board", label: "白板", Icon: Workflow },
  { id: "design", label: "UI 画布", Icon: PenTool },
  { id: "media", label: "媒体导演", Icon: Clapperboard },
];

const CREATE_DROPDOWN_ITEMS: ReadonlyArray<{
  kind: DocKind;
  label: string;
  desc: string;
  Icon: typeof FileText;
}> = [
  { kind: "doc", label: "文档", desc: "Markdown / 富文本双视图文档", Icon: FileText },
  { kind: "sheet", label: "表格", desc: "万行虚拟化电子表格 + 看板视图", Icon: Table2 },
  { kind: "pdf_template", label: "PDF 模板", desc: "A4 矢量发票 / 报价单 / 协议 / 周报", Icon: FileCheck2 },
  { kind: "code", label: "代码片段", desc: "实时 HTML/JS 交互沙箱与代码笔记", Icon: FileCode2 },
  { kind: "slide", label: "演示文稿", desc: "多页幻灯片与讲稿", Icon: Presentation },
  { kind: "board", label: "白板", desc: "自由流程图与架构节点白板", Icon: Workflow },
  { kind: "design", label: "UI 画布", desc: "响应式界面原型与样式检查器", Icon: PenTool },
  { kind: "media", label: "媒体导演", desc: "多镜头分镜脚本与视频导演台", Icon: Clapperboard },
];

const KIND_ICON: Record<DocKind, typeof FileText> = {
  doc: FileText,
  sheet: Table2,
  pdf: FileText,
  pdf_template: FileCheck2,
  board: Workflow,
  slide: Presentation,
  design: PenTool,
  code: FileCode2,
  media: Clapperboard,
};

const KIND_LABEL: Record<DocKind, string> = DOC_KIND_LABEL;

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
              className="mt-0.5 inline-block max-w-[100px] truncate rounded-[5px] px-2 py-0.5 text-[8px] font-medium text-white"
              style={{ background: "#0071E3" }}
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
    const fileName = doc.pdfFileName?.trim() || `${doc.title || "未命名"}.pdf`;
    const sizeText = formatPdfBytes(doc.pdfSizeBytes);
    return (
      <div className="flex h-full w-full items-center justify-center px-6 pt-3 pb-2">
        <div
          className="flex h-full w-full max-w-[110px] flex-col justify-between rounded-[6px] bg-white px-2.5 py-2.5 text-[#111827]"
          style={{
            border: "0.5px solid rgba(15,23,42,0.12)",
            boxShadow: "0 4px 12px rgba(15,23,42,0.08)",
          }}
        >
          <div>
            <div className="flex items-center justify-between gap-1">
              <span
                className="inline-flex items-center rounded-[4px] px-1.5 py-[1px]"
                style={{
                  background: "rgba(220, 38, 38, 0.1)",
                  color: "#C82333",
                  fontSize: 8,
                  fontWeight: 700,
                  letterSpacing: "0.03em",
                }}
              >
                PDF
              </span>
              {sizeText ? (
                <span className="tp-tabular truncate" style={{ fontSize: 6.5, color: "#6B7280" }}>
                  {sizeText}
                </span>
              ) : null}
            </div>
            <div
              className="mt-2 line-clamp-2 break-all"
              style={{ fontSize: 8, fontWeight: 500, color: "#1F2937", lineHeight: 1.35 }}
            >
              {fileName}
            </div>
          </div>
          <div className="flex flex-col gap-1 opacity-45">
            <div className="h-[2px] w-full rounded-full bg-[#CBD5E1]" />
            <div className="h-[2px] w-3/4 rounded-full bg-[#CBD5E1]" />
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
  onOpenDoc,
  onOpenFolder,
}: {
  navFilter?: DocsNavFilter;
  onOpenDoc: (doc: DocItem) => void;
  onOpenFolder: (folder: MountedFolder) => void;
}) {
  const { snapshot, refreshSnapshot } = useAppState();
  const [query, setQuery] = useState("");
  const [pillarFilter, setPillarFilter] = useState<OfficePillarFilter>("all");
  const [createMenuOpen, setCreateMenuOpen] = useState(false);
  const createMenuRef = useRef<HTMLDivElement | null>(null);
  const [mountModal, setMountModal] = useState(false);
  const [mountName, setMountName] = useState("");
  const [mountPath, setMountPath] = useState("");
  const [mountError, setMountError] = useState<string | null>(null);
  const [mounting, setMounting] = useState(false);
  const [wallError, setWallError] = useState<string | null>(null);
  const [confirmTarget, setConfirmTarget] = useState<{ kind: "doc" | "folder"; id: string } | null>(null);
  const [uploadingPdf, setUploadingPdf] = useState(false);
  const [draggingPdf, setDraggingPdf] = useState(false);
  const [selectedCategory, setSelectedCategory] = useState<string | null>(null);
  const [addingCategory, setAddingCategory] = useState(false);
  const [newCategoryName, setNewCategoryName] = useState("");
  const [savingCategory, setSavingCategory] = useState(false);
  const [categoryMenuDocId, setCategoryMenuDocId] = useState<string | null>(null);
  const [popoverNewCategory, setPopoverNewCategory] = useState("");
  const [assigningDocId, setAssigningDocId] = useState<string | null>(null);
  const pdfInputRef = useRef<HTMLInputElement | null>(null);
  const dragDepthRef = useRef(0);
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
    if (!createMenuOpen) return;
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

  const matchesPillar = (kind: DocKind): boolean => {
    if (pillarFilter === "all") return true;
    if (pillarFilter === "code_slide") return kind === "code" || kind === "slide";
    return kind === pillarFilter;
  };

  const q = query.trim().toLowerCase();
  const docs = snapshot.docs
    .filter((d) => {
      if (!isDocVisibleInCategory(d, navFilter, localNodeId)) return false;
      if (!matchesPillar(d.kind)) return false;
      if (selectedCategory) {
        const docCat = ((d as DocWithCategory).category ?? "").trim();
        if (docCat !== selectedCategory) return false;
      }
      return !q || d.title.toLowerCase().includes(q) || d.content.toLowerCase().includes(q);
    })
    .sort((a, b) => b.updatedAt - a.updatedAt);

  const showFolders = !selectedCategory && (pillarFilter === "all" || pillarFilter === "code_slide");
  const folders = !showFolders
    ? []
    : navFilter.kind === "all"
      ? snapshot.mountedFolders.filter((f) => !q || f.name.toLowerCase().includes(q) || f.rootPath.toLowerCase().includes(q))
      : navFilter.kind === "project"
        ? snapshot.mountedFolders.filter(
            (f) => f.projectId === navFilter.projectId && (!q || f.name.toLowerCase().includes(q) || f.rootPath.toLowerCase().includes(q)),
          )
        : [];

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
    try {
      const res = await fetch(`${API_ORIGIN}/api/docs/${encodeURIComponent(doc.id)}`, { method: "DELETE" });
      if (!res.ok) {
        const data = (await res.json().catch(() => null)) as { error?: string } | null;
        setWallError(data?.error ?? `删除文档失败 (HTTP ${res.status})`);
        return;
      }
      await refreshSnapshot();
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

  const handleQuickCreate = async (kind: DocKind) => {
    setCreateMenuOpen(false);
    const payload = getDefaultDocCreatePayload(
      kind,
      undefined,
      navFilter.kind === "project" ? navFilter.projectId : null,
    );
    const created = await desktopApi.createDoc(payload);
    await refreshSnapshot();
    if (created) {
      onOpenDoc(created);
    }
  };

  const uploadPdfFile = async (file: File) => {
    setWallError(null);
    setUploadingPdf(true);
    try {
      const dataBase64 = await readFileAsBase64(file);
      const created = await desktopApi.createDoc({
        title: file.name.replace(/\.pdf$/i, "") || "未命名 PDF",
        kind: "pdf",
        projectId: navFilter.kind === "project" ? navFilter.projectId : null,
        dataBase64,
        fileName: file.name,
      });
      if (!created) {
        setWallError("上传 PDF 失败，请检查本机服务连接后重试");
        return;
      }
      await refreshSnapshot();
      onOpenDoc(created);
    } catch {
      setWallError("读取或上传 PDF 文件失败");
    } finally {
      setUploadingPdf(false);
    }
  };

  const handlePdfFileInputChange = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    void uploadPdfFile(file);
  };

  const handleDragEnter = (e: DragEvent<HTMLDivElement>) => {
    if (!e.dataTransfer.types.includes("Files")) return;
    e.preventDefault();
    dragDepthRef.current += 1;
    setDraggingPdf(true);
  };

  const handleDragOver = (e: DragEvent<HTMLDivElement>) => {
    if (!e.dataTransfer.types.includes("Files")) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "copy";
  };

  const handleDragLeave = (e: DragEvent<HTMLDivElement>) => {
    if (!e.dataTransfer.types.includes("Files")) return;
    e.preventDefault();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) setDraggingPdf(false);
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    if (!e.dataTransfer.types.includes("Files")) return;
    e.preventDefault();
    dragDepthRef.current = 0;
    setDraggingPdf(false);
    const pdfFile = Array.from(e.dataTransfer.files).find(
      (f) => f.type === "application/pdf" || /\.pdf$/i.test(f.name),
    );
    if (!pdfFile) {
      setWallError("仅支持拖入 .pdf 格式文件");
      return;
    }
    void uploadPdfFile(pdfFile);
  };

  const headerTitle =
    navFilter.kind === "private"
      ? "我的文档"
      : navFilter.kind === "shared"
        ? "共享给我"
        : navFilter.kind === "project"
          ? activeProject?.name ?? "项目文档"
          : "全部文档";

  const headerSubtitle =
    navFilter.kind === "private"
      ? "仅自己可见的私有文档、表格、白板与幻灯片。"
      : navFilter.kind === "shared"
        ? "已与项目或好友共享的协作文档。"
        : navFilter.kind === "project"
          ? activeProject?.description || "该项目下的共享文档、表格与挂载代码目录。"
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
        ref={pdfInputRef}
        type="file"
        accept="application/pdf,.pdf"
        className="hidden"
        onChange={handlePdfFileInputChange}
      />
      {draggingPdf ? (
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
            松开即可上传 PDF 文件
          </div>
          <div style={{ fontSize: 12, color: "var(--ink-tertiary)" }}>
            将保存到当前工作区并立即打开在线预览
          </div>
        </div>
      ) : null}
      <header className="app-drag-region shrink-0 px-8 pt-6 pb-4" style={{ borderBottom: "0.5px solid var(--edge-hairline)" }}>
        <div className="mx-auto flex w-full max-w-[1040px] flex-col gap-4">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="flex min-w-0 items-center gap-3">
              {activeProject ? <ProjectLogo project={activeProject} size={36} /> : null}
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <h1 className="tp-title truncate" style={{ fontSize: 21, fontWeight: 600, lineHeight: 1.2 }}>
                    {headerTitle}
                  </h1>
                  <span className="tp-tabular" style={{ fontSize: 12, color: "var(--ink-muted)" }}>
                    {docs.length + folders.length}
                  </span>
                </div>
                <p className="mt-1 truncate" style={{ fontSize: 12.5, color: "var(--ink-tertiary)", margin: 0 }}>
                  {headerSubtitle}
                </p>
              </div>
            </div>

            <div className="app-no-drag flex shrink-0 items-center gap-2">
              <div
                className="flex h-[30px] w-[204px] items-center gap-2 rounded-full px-3"
                style={{ background: "var(--bg-subtle)", border: "0.5px solid var(--edge-hairline)" }}
              >
                <Search size={13} style={{ color: "var(--ink-tertiary)" }} />
                <input
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="搜索文档…"
                  className="min-w-0 flex-1 bg-transparent outline-none"
                  style={{ fontSize: 12.5, color: "var(--ink-primary)" }}
                />
              </div>
              <Button
                size="sm"
                variant="secondary"
                disabled={uploadingPdf}
                onClick={() => pdfInputRef.current?.click()}
              >
                {uploadingPdf ? <Loader2 size={14} className="animate-spin" /> : <Upload size={14} />}
                {uploadingPdf ? "上传中…" : "上传 PDF"}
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
                    {CREATE_DROPDOWN_ITEMS.map(({ kind, label, desc, Icon }) => (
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
                        pdfInputRef.current?.click();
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
                          上传 PDF
                        </span>
                        <span className="block truncate text-[10.5px]" style={{ color: "var(--ink-tertiary)" }}>
                          导入本地 .pdf 文件在线预览与共享
                        </span>
                      </span>
                    </button>
                  </div>
                ) : null}
              </div>
            </div>
          </div>

          {/* 6-Pillar Office & Creation Filter Tabs */}
          <div className="app-no-drag flex items-center gap-1.5 overflow-x-auto pb-0.5">
            {PILLAR_TABS.map(({ id, label, Icon }) => {
              const active = pillarFilter === id;
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => setPillarFilter(id)}
                  className="tp-press inline-flex h-[28px] shrink-0 items-center gap-1.5 rounded-full px-3 transition-all cursor-pointer"
                  style={{
                    fontSize: 12,
                    fontWeight: active ? 600 : 450,
                    background: active ? "var(--ink-primary)" : "var(--bg-subtle)",
                    color: active ? "var(--bg-canvas)" : "var(--ink-secondary)",
                    border: active ? "0.5px solid transparent" : "0.5px solid var(--edge-hairline)",
                  }}
                >
                  <Icon size={12.5} strokeWidth={1.7} />
                  <span>{label}</span>
                </button>
              );
            })}
          </div>

          {/* Custom Categories Filter Row */}
          <div className="app-no-drag flex flex-wrap items-center gap-1.5">
            <span
              className="inline-flex shrink-0 items-center gap-1 pr-1"
              style={{ fontSize: 11.5, color: "var(--ink-muted)" }}
            >
              <Tag size={11.5} strokeWidth={1.7} />
              <span>分类</span>
            </span>
            <button
              type="button"
              onClick={() => setSelectedCategory(null)}
              className="tp-press inline-flex h-[24px] shrink-0 items-center rounded-full px-2.5 transition-colors cursor-pointer"
              style={{
                fontSize: 11.5,
                fontWeight: selectedCategory === null ? 600 : 450,
                background: selectedCategory === null ? "var(--ink-primary)" : "transparent",
                color: selectedCategory === null ? "var(--bg-canvas)" : "var(--ink-secondary)",
                border:
                  selectedCategory === null
                    ? "0.5px solid var(--ink-primary)"
                    : "0.5px solid var(--edge-hairline)",
              }}
            >
              全部类别
            </button>
            {customCategories.map((cat) => {
              const active = selectedCategory === cat;
              return (
                <div
                  key={cat}
                  className="group/cat inline-flex h-[24px] shrink-0 items-center rounded-full transition-colors"
                  style={{
                    background: active ? "var(--ink-primary)" : "var(--bg-subtle)",
                    color: active ? "var(--bg-canvas)" : "var(--ink-secondary)",
                    border: active ? "0.5px solid var(--ink-primary)" : "0.5px solid var(--edge-hairline)",
                  }}
                >
                  <button
                    type="button"
                    onClick={() => setSelectedCategory(active ? null : cat)}
                    className="h-full border-0 bg-transparent pl-2.5 pr-1.5 cursor-pointer"
                    style={{
                      fontSize: 11.5,
                      fontWeight: active ? 600 : 450,
                      color: "inherit",
                    }}
                  >
                    {cat}
                  </button>
                  <button
                    type="button"
                    aria-label={`删除类别 ${cat}`}
                    title={`删除类别「${cat}」`}
                    onClick={(e) => {
                      e.stopPropagation();
                      void handleDeleteCategory(cat);
                    }}
                    className="mr-1 inline-flex h-4 w-4 items-center justify-center rounded-full border-0 bg-transparent opacity-0 transition-opacity group-hover/cat:opacity-100 hover:bg-black/10 dark:hover:bg-white/15 cursor-pointer"
                    style={{ color: "inherit" }}
                  >
                    <X size={10} />
                  </button>
                </div>
              );
            })}
            {addingCategory ? (
              <div
                className="inline-flex h-[24px] items-center gap-1 rounded-full pl-2.5 pr-1"
                style={{
                  background: "var(--bg-elevated)",
                  border: "0.5px solid var(--edge-strong)",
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
                  placeholder="类别名称…"
                  disabled={savingCategory}
                  className="w-[96px] border-0 bg-transparent outline-none"
                  style={{ fontSize: 11.5, color: "var(--ink-primary)" }}
                />
                <button
                  type="button"
                  disabled={!newCategoryName.trim() || savingCategory}
                  onClick={() => void handleAddCategory()}
                  title="保存"
                  className="inline-flex h-4 w-4 items-center justify-center rounded-full border-0 bg-transparent cursor-pointer disabled:opacity-40"
                  style={{ color: "var(--ink-primary)" }}
                >
                  <Check size={11} />
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setAddingCategory(false);
                    setNewCategoryName("");
                  }}
                  title="取消"
                  className="inline-flex h-4 w-4 items-center justify-center rounded-full border-0 bg-transparent cursor-pointer"
                  style={{ color: "var(--ink-muted)" }}
                >
                  <X size={10.5} />
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setAddingCategory(true)}
                className="tp-press inline-flex h-[24px] shrink-0 items-center gap-1 rounded-full px-2.5 transition-colors hover:bg-[var(--bg-hover)] cursor-pointer"
                style={{
                  fontSize: 11.5,
                  fontWeight: 450,
                  background: "transparent",
                  color: "var(--ink-tertiary)",
                  border: "0.5px dashed var(--edge-strong)",
                }}
              >
                <Plus size={11} />
                <span>新建类别</span>
              </button>
            )}
          </div>
        </div>
      </header>

      <div className="flex-1 overflow-y-auto px-8 pt-3 pb-12">
        <div className="mx-auto w-full max-w-[1040px]">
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
          {docs.length === 0 && folders.length === 0 ? (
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
          ) : (
            <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4">
            {docs.map((doc) => {
              const Icon = KIND_ICON[doc.kind] ?? FileText;
              const proj = snapshot.projects.find((p) => p.id === doc.projectId);
              const ownership = resolveDocAccessBadge(doc, snapshot.me, snapshot.projects, localNodeId);
              const isRemoteDoc = ownership.isRemote;
              const docCategory = ((doc as DocWithCategory).category ?? "").trim() || null;
              const isCategoryMenuOpen = categoryMenuDocId === doc.id;
              return (
                <div
                  key={doc.id}
                  onClick={() => onOpenDoc(doc)}
                  role="button"
                  tabIndex={0}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      onOpenDoc(doc);
                    }
                  }}
                  className={cn(
                    "group tp-press relative flex flex-col rounded-[18px] text-left transition-shadow hover:shadow-[var(--shadow-float)] cursor-pointer",
                    isCategoryMenuOpen && "z-30",
                  )}
                  style={{ background: "var(--bg-elevated)", border: "0.5px solid var(--edge-hairline)" }}
                >
                  {!isRemoteDoc ? (
                    confirmTarget?.kind === "doc" && confirmTarget.id === doc.id ? (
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
                          确认删除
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
                        aria-label={`删除文档 ${doc.title}`}
                        title="删除文档"
                        onClick={(e) => {
                          e.stopPropagation();
                          setConfirmTarget({ kind: "doc", id: doc.id });
                        }}
                        className="absolute top-2.5 right-2.5 z-10 hidden h-6 w-6 items-center justify-center rounded-full border-0 transition-opacity group-hover:inline-flex cursor-pointer"
                        style={{
                          background: "var(--bg-elevated)",
                          border: "0.5px solid var(--edge-hairline)",
                          color: "var(--ink-secondary)",
                          boxShadow: "var(--shadow-xs)",
                        }}
                      >
                        <Trash2 size={11.5} />
                      </button>
                    )
                  ) : null}
                  <div
                    className="relative flex h-[144px] w-full overflow-hidden rounded-t-[18px]"
                    style={{ background: "var(--bg-subtle)", borderBottom: "0.5px solid var(--edge-hairline)" }}
                  >
                    <DocThumbnail doc={doc} />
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
                      <Icon size={10.5} strokeWidth={1.7} />
                      {KIND_LABEL[doc.kind]}
                    </span>
                  </div>
                  <div className="flex flex-col gap-1.5 px-4 py-3">
                    <div className="flex items-center justify-between gap-1.5">
                      <div className="min-w-0 flex-1 truncate" style={{ fontSize: 13.5, fontWeight: 600, color: "var(--ink-primary)" }}>
                        {doc.title}
                      </div>
                      <div
                        data-doc-category-popover
                        className="relative shrink-0"
                        onClick={(e) => e.stopPropagation()}
                      >
                        {docCategory ? (
                          <button
                            type="button"
                            title={`分类：${docCategory}（点击更改）`}
                            onClick={() => {
                              setCategoryMenuDocId(isCategoryMenuOpen ? null : doc.id);
                              setPopoverNewCategory("");
                            }}
                            className="inline-flex max-w-[92px] items-center gap-1 rounded-full px-2 py-[1px] transition-colors hover:bg-[var(--bg-hover)] cursor-pointer"
                            style={{
                              fontSize: 10,
                              fontWeight: 500,
                              background: "var(--bg-subtle)",
                              color: "var(--ink-secondary)",
                              border: "0.5px solid var(--edge-hairline)",
                            }}
                          >
                            <Tag size={9} className="shrink-0" />
                            <span className="truncate">{docCategory}</span>
                          </button>
                        ) : !isRemoteDoc ? (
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
                                    <span className="truncate">{cat}</span>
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
                onClick={() => onOpenFolder(folder)}
                role="button"
                tabIndex={0}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    onOpenFolder(folder);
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
    </div>
  );
}
