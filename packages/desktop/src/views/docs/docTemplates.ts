import type { DocItem, DocKind, SlidePage } from "@3pace/shared";
import { normalizeNodeId } from "../../lib/api.ts";

const API_ORIGIN =
  typeof window !== "undefined" && window.location.protocol === "file:" ? "http://127.0.0.1:19300" : "";

export type DocCategoryFilter =
  | "all"
  | "private"
  | "shared"
  | { kind: "all" }
  | { kind: "private" }
  | { kind: "shared" }
  | { kind: "project"; projectId: string };

type SharedMetaDocItem = DocItem & {
  sharedByFriendId?: string | null;
  ownerNodeId?: string | null;
  isRemoteShared?: boolean;
};

/**
 * Strictly returns true ONLY for documents explicitly shared by another peer/friend,
 * never for documents created locally by the current user.
 */
export function isRemoteSharedDoc(doc: DocItem, localNodeId?: string | null): boolean {
  const d = doc as SharedMetaDocItem;
  if (d.isRemoteShared === true) return true;
  if (typeof d.sharedByFriendId === "string" && d.sharedByFriendId.trim().length > 0) {
    return true;
  }
  const normOwnerNode = normalizeNodeId(d.ownerNodeId);
  const normLocalNode = normalizeNodeId(localNodeId);
  if (normOwnerNode && (!normLocalNode || normOwnerNode !== normLocalNode)) {
    return true;
  }
  return false;
}

/**
 * Returns true for locally owned private documents (never remote-shared docs).
 */
export function isMyPrivateDoc(doc: DocItem, localNodeId?: string | null): boolean {
  return !isRemoteSharedDoc(doc, localNodeId) && doc.visibility === "private";
}

/**
 * Unified category visibility predicate shared by DocsLeftTree, DocsCardWall,
 * and DocsWorkspaceView so sidebar counts and wall lists never drift.
 */
export function isDocVisibleInCategory(
  doc: DocItem,
  category: DocCategoryFilter,
  localNodeId?: string | null,
): boolean {
  const kind = typeof category === "string" ? category : category.kind;
  if (kind === "all") return true;
  if (kind === "private") return isMyPrivateDoc(doc, localNodeId);
  if (kind === "shared") return isRemoteSharedDoc(doc, localNodeId);
  if (typeof category === "object" && category.kind === "project") {
    return doc.projectId === category.projectId;
  }
  return true;
}

export type PdfTemplatePresetId = "invoice" | "quotation" | "contract" | "weekly_report";
export type PdfCurrency = "CNY" | "USD" | "EUR";
export type PdfTemplateMode = "form" | "custom_html";

export interface PdfLineItem {
  id: string;
  name: string;
  spec: string;
  qty: number;
  unitPrice: number;
}

export interface PdfTemplatePage {
  id: string;
  name: string;
  data: Omit<PdfTemplateData, "pages" | "activePageId">;
}

export interface PdfTemplateData {
  version: 1;
  mode?: PdfTemplateMode;
  customHtml?: string;
  preset: PdfTemplatePresetId;
  landscape: boolean;
  currency: PdfCurrency;
  taxRate: number;
  docTitle: string;
  docSubtitle: string;
  docNo: string;
  issueDate: string;
  dueDate: string;
  issuerName: string;
  issuerMeta: string;
  recipientName: string;
  recipientMeta: string;
  items: PdfLineItem[];
  summaryText: string;
  notes: string;
  signatureLeftLabel: string;
  signatureRightLabel: string;
  pages?: PdfTemplatePage[];
  activePageId?: string;
}

export interface MediaCharacter {
  id: string;
  name: string;
  traits: string;
  color: string;
}

export interface MediaRenderedVideo {
  url: string;
  filename?: string;
  bytes?: number;
  durationSec?: number;
  encoder?: string;
  sceneCount?: number;
  renderedAt?: number;
}

export interface MediaStoryboardScene {
  id: string;
  title: string;
  durationSec: number;
  shotType: string;
  visualPrompt: string;
  narration: string;
  assetUrl?: string | null;
  themeColor?: string;
}

export interface MediaStoryboardData {
  version: 1;
  title: string;
  aspectRatio: "16:9" | "9:16" | "1:1" | "2.39:1";
  stylePreset: string;
  fps: number;
  characters?: MediaCharacter[];
  renderedVideo?: MediaRenderedVideo | null;
  scenes: MediaStoryboardScene[];
}

export const DOC_KIND_LABEL: Record<string, string> = {
  doc: "文档",
  sheet: "表格",
  pdf: "PDF 文件",
  pdf_template: "PDF 模板",
  board: "白板",
  slide: "演示文稿",
  design: "UI 画布",
  code: "代码",
  media: "媒体导演",
  file: "文件",
  folder: "文件夹",
};

export interface FileDocFields {
  fileUrl?: string | null;
  fileAttachmentId?: string | null;
  fileName?: string | null;
  fileSizeBytes?: number | null;
  fileMime?: string | null;
  category?: string | null;
}

export type DocItemWithFile = DocItem & FileDocFields;

export function isFileDoc(doc: DocItem | null | undefined): boolean {
  return Boolean(doc && (doc.kind as string) === "file");
}

export function isFolderDoc(doc: DocItem | null | undefined): boolean {
  return Boolean(doc && (doc.kind as string) === "folder");
}

export function getDocFileExtension(fileName?: string | null): string {
  const name = (fileName ?? "").trim();
  const dot = name.lastIndexOf(".");
  if (dot <= 0 || dot === name.length - 1) return "";
  return name.slice(dot + 1).toLowerCase();
}

export function isZipFileDoc(doc: DocItem | null | undefined): boolean {
  if (!isFileDoc(doc) || !doc) return false;
  const f = doc as DocItemWithFile;
  const ext = getDocFileExtension(f.fileName || f.title);
  const mime = (f.fileMime ?? "").toLowerCase();
  return ext === "zip" || mime === "application/zip" || mime === "application/x-zip-compressed";
}

export function resolveDocAssetUrl(raw?: string | null): string {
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

export function readFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === "string" ? reader.result : "";
      const commaIdx = result.indexOf(",");
      resolve(commaIdx >= 0 ? result.slice(commaIdx + 1) : result);
    };
    reader.onerror = () => reject(reader.error ?? new Error("读取文件失败"));
    reader.readAsDataURL(file);
  });
}

export function formatPdfBytes(bytes?: number | null): string {
  if (typeof bytes !== "number" || !Number.isFinite(bytes) || bytes <= 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export const PDF_PRESET_META: ReadonlyArray<{
  id: PdfTemplatePresetId;
  label: string;
  enLabel: string;
}> = [
  { id: "invoice", label: "商业发票", enLabel: "Invoice" },
  { id: "quotation", label: "项目报价单", enLabel: "Quotation" },
  { id: "contract", label: "合作协议", enLabel: "Contract" },
  { id: "weekly_report", label: "项目周报", enLabel: "Weekly Report" },
];

function todayIso(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function addDaysIso(days: number): string {
  const d = new Date(Date.now() + days * 86_400_000);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export function createPdfTemplatePreset(preset: PdfTemplatePresetId = "invoice"): PdfTemplateData {
  const today = todayIso();
  const due = addDaysIso(14);
  const yearTag = today.slice(0, 4);

  if (preset === "quotation") {
    return {
      version: 1,
      preset: "quotation",
      landscape: false,
      currency: "CNY",
      taxRate: 6,
      docTitle: "项目报价单",
      docSubtitle: "PROJECT QUOTATION",
      docNo: `QT-${yearTag}-001`,
      issueDate: today,
      dueDate: addDaysIso(30),
      issuerName: "3pace Studio 创意与工程工作室",
      issuerMeta: "上海市静安区 · hello@3pace.studio · +86 21 5550 1930",
      recipientName: "星辰科技有限公司",
      recipientMeta: "产品与研发部 · 联系人：林先生 · product@example.com",
      items: [
        { id: "it-1", name: "产品交互与设计系统", spec: "全端 Figma 组件库 + 响应式规范", qty: 1, unitPrice: 28000 },
        { id: "it-2", name: "前端工程与动效交付", spec: "Desktop + Mobile 双端适配", qty: 1, unitPrice: 42000 },
        { id: "it-3", name: "AI 工作流与接口联调", spec: "含本地模型与云端多模型路由", qty: 1, unitPrice: 18000 },
      ],
      summaryText: "本报价含 30 天上线保障与 2 轮视觉精修，不包含第三方云服务资源采购费用。",
      notes: "1. 报价有效期为签发日起 30 天。\n2. 付款节点：签约支付 50%，验收交付后 7 个工作日内支付尾款 50%。",
      signatureLeftLabel: "报价方代表（签章）",
      signatureRightLabel: "客户确认（签章）",
    };
  }

  if (preset === "contract") {
    return {
      version: 1,
      preset: "contract",
      landscape: false,
      currency: "CNY",
      taxRate: 0,
      docTitle: "技术开发与设计合作协议",
      docSubtitle: "SERVICE AGREEMENT",
      docNo: `CTR-${yearTag}-008`,
      issueDate: today,
      dueDate: addDaysIso(60),
      issuerName: "甲方（委托方）：星辰科技有限公司",
      issuerMeta: "统一社会信用代码：91310000MA1XXXXXXX · 地址：上海市浦东新区",
      recipientName: "乙方（受托方）：3pace Studio",
      recipientMeta: "联系人：项目总监 · 邮箱：legal@3pace.studio",
      items: [
        { id: "it-1", name: "阶段一：架构设计与原型评审", spec: "交付 PRD + 交互原型 + 技术方案", qty: 1, unitPrice: 30000 },
        { id: "it-2", name: "阶段二：核心功能研发与测试", spec: "交付源码仓库 + 自动化测试报告", qty: 1, unitPrice: 50000 },
        { id: "it-3", name: "阶段三：正式部署与交付培训", spec: "上线验收 + 运维手册", qty: 1, unitPrice: 20000 },
      ],
      summaryText:
        "一、合作范围：乙方按本协议约定里程碑完成设计、开发与上线交付。\n二、知识产权：全部费用结清后，项目定制成果知识产权归甲方所有。\n三、保密义务：双方对合作期间接触到的商业与技术信息负有严格保密义务。",
      notes: "本协议一式两份，甲乙双方各执一份，自双方授权代表签字盖章之日起生效。",
      signatureLeftLabel: "甲方授权代表（签章）",
      signatureRightLabel: "乙方授权代表（签章）",
    };
  }

  if (preset === "weekly_report") {
    return {
      version: 1,
      preset: "weekly_report",
      landscape: false,
      currency: "CNY",
      taxRate: 0,
      docTitle: "项目进展周报",
      docSubtitle: "WEEKLY PROJECT REPORT",
      docNo: `WK-${yearTag}-W18`,
      issueDate: today,
      dueDate: addDaysIso(7),
      issuerName: "汇报人 / 团队：核心产品研发组",
      issuerMeta: "周期：本周一至周五 · 项目代号：3pace v0.3",
      recipientName: "抄送：产品委员会 & 全体项目成员",
      recipientMeta: "总体状态：正常推进（绿灯）",
      items: [
        { id: "it-1", name: "桌面端办公套件升级", spec: "完成虚拟化表格、看板视图与 PDF 模板引擎", qty: 100, unitPrice: 1 },
        { id: "it-2", name: "本地模型与 MCP 开放", spec: "Ollama / MLX 自动探测与外部客户端配置", qty: 90, unitPrice: 1 },
        { id: "it-3", name: "移动端体验对齐", spec: "支持 PDF / XLSX 一键导出与新文档预览", qty: 85, unitPrice: 1 },
      ],
      summaryText:
        "【本周亮点】\n• 表格引擎完成虚拟滚动升级，万行数据稳定 60fps。\n• 矢量 A4 PDF 模板工作室上线，支持 Electron 原生无损导出。\n\n【下周计划】\n• 完成媒体导演时间轴联调与端到端回归验证。",
      notes: "风险提示：暂无阻塞项；如需调整下周优先级，请于周一例会前同步。",
      signatureLeftLabel: "项目负责人确认",
      signatureRightLabel: "审阅人批注",
    };
  }

  // Default: Commercial Invoice
  return {
    version: 1,
    preset: "invoice",
    landscape: false,
    currency: "CNY",
    taxRate: 6,
    docTitle: "商业发票 / 账单",
    docSubtitle: "COMMERCIAL INVOICE",
    docNo: `INV-${yearTag}-001`,
    issueDate: today,
    dueDate: due,
    issuerName: "3pace Studio",
    issuerMeta: "上海市静安区南京西路 1266 号 · billing@3pace.studio",
    recipientName: "Acme Technology Co., Ltd.",
    recipientMeta: "财务部收 · finance@acme.example",
    items: [
      { id: "it-1", name: "企业版工作区年度订阅", spec: "10 席位 · 含多端 P2P 加密同步", qty: 10, unitPrice: 1200 },
      { id: "it-2", name: "专属 AI 工作流定制服务", spec: "自动化审批与报表生成", qty: 1, unitPrice: 8500 },
      { id: "it-3", name: "私有化部署技术支持", spec: "含环境巡检与安全加固", qty: 2, unitPrice: 2400 },
    ],
    summaryText: "",
    notes: "收款账户：招商银行上海分行 · 账号 6214 **** **** 8890\n请在汇款备注中填写发票编号，收到款项后 1 个工作日内开具电子票据。",
    signatureLeftLabel: "开票方经办（签章）",
    signatureRightLabel: "付款方确认",
  };
}

export function createDefaultPdfTemplateJson(preset: PdfTemplatePresetId = "invoice"): string {
  return JSON.stringify(createPdfTemplatePreset(preset), null, 2);
}

export function isRawHtmlDocument(rawContent: string): boolean {
  if (!rawContent) return false;
  return /^\s*(?:<!doctype\s+html\b|<html(?:\s|>))/i.test(rawContent);
}

export function sanitizeCustomPdfHtml(html: string): string {
  if (!html) return "";
  return html
    .replace(/<style[^>]*\bid=["']__tp-a4-edit-style["'][^>]*>[\s\S]*?<\/style>/gi, "")
    .replace(/\s+contenteditable(?:=(?:"[^"]*"|'[^']*'|[^\s>]+))?/gi, "")
    .replace(/\s+data-tp-inline-edit(?:=(?:"[^"]*"|'[^']*'|[^\s>]+))?/gi, "");
}

export function extractSinglePagePdfData(data: PdfTemplateData): Omit<PdfTemplateData, "pages" | "activePageId"> {
  const { pages: _pages, activePageId: _activePageId, ...single } = data;
  return single;
}

export function getPdfTemplatePages(data: PdfTemplateData): {
  pages: PdfTemplatePage[];
  activePageId: string;
  activePage: PdfTemplatePage;
} {
  if (Array.isArray(data.pages) && data.pages.length > 0) {
    const activePage =
      (data.activePageId ? data.pages.find((p) => p.id === data.activePageId) : undefined) ?? data.pages[0]!;
    return {
      pages: data.pages,
      activePageId: activePage.id,
      activePage,
    };
  }
  const fallbackPage: PdfTemplatePage = {
    id: "page-1",
    name: "第 1 页",
    data: extractSinglePagePdfData(data),
  };
  return {
    pages: [fallbackPage],
    activePageId: fallbackPage.id,
    activePage: fallbackPage,
  };
}

function normalizeSinglePdfPageData(
  parsed: Partial<PdfTemplateData> | undefined | null,
  fallbackTitle?: string,
): Omit<PdfTemplateData, "pages" | "activePageId"> {
  const base = createPdfTemplatePreset("invoice");
  if (!parsed || typeof parsed !== "object") {
    return fallbackTitle ? { ...base, docTitle: fallbackTitle } : base;
  }
  const mode: PdfTemplateMode = parsed.mode === "custom_html" ? "custom_html" : "form";
  const customHtml = typeof parsed.customHtml === "string" ? parsed.customHtml : undefined;
  const preset: PdfTemplatePresetId =
    parsed.preset === "invoice" ||
    parsed.preset === "quotation" ||
    parsed.preset === "contract" ||
    parsed.preset === "weekly_report"
      ? parsed.preset
      : "invoice";
  const presetDefaults = createPdfTemplatePreset(preset);
  const items: PdfLineItem[] = Array.isArray(parsed.items)
    ? parsed.items.map((item, idx) => ({
        id: typeof item?.id === "string" && item.id ? item.id : `it-${idx + 1}`,
        name: typeof item?.name === "string" ? item.name : "",
        spec: typeof item?.spec === "string" ? item.spec : "",
        qty: typeof item?.qty === "number" && Number.isFinite(item.qty) ? item.qty : Number(item?.qty) || 0,
        unitPrice:
          typeof item?.unitPrice === "number" && Number.isFinite(item.unitPrice)
            ? item.unitPrice
            : Number(item?.unitPrice) || 0,
      }))
    : presetDefaults.items;

  return {
    version: 1,
    mode,
    ...(customHtml !== undefined ? { customHtml } : {}),
    preset,
    landscape: Boolean(parsed.landscape),
    currency: parsed.currency === "USD" || parsed.currency === "EUR" ? parsed.currency : "CNY",
    taxRate: typeof parsed.taxRate === "number" && Number.isFinite(parsed.taxRate) ? parsed.taxRate : presetDefaults.taxRate,
    docTitle: typeof parsed.docTitle === "string" ? parsed.docTitle : fallbackTitle || presetDefaults.docTitle,
    docSubtitle: typeof parsed.docSubtitle === "string" ? parsed.docSubtitle : presetDefaults.docSubtitle,
    docNo: typeof parsed.docNo === "string" ? parsed.docNo : presetDefaults.docNo,
    issueDate: typeof parsed.issueDate === "string" ? parsed.issueDate : presetDefaults.issueDate,
    dueDate: typeof parsed.dueDate === "string" ? parsed.dueDate : presetDefaults.dueDate,
    issuerName: typeof parsed.issuerName === "string" ? parsed.issuerName : presetDefaults.issuerName,
    issuerMeta: typeof parsed.issuerMeta === "string" ? parsed.issuerMeta : presetDefaults.issuerMeta,
    recipientName: typeof parsed.recipientName === "string" ? parsed.recipientName : presetDefaults.recipientName,
    recipientMeta: typeof parsed.recipientMeta === "string" ? parsed.recipientMeta : presetDefaults.recipientMeta,
    items,
    summaryText: typeof parsed.summaryText === "string" ? parsed.summaryText : presetDefaults.summaryText,
    notes: typeof parsed.notes === "string" ? parsed.notes : presetDefaults.notes,
    signatureLeftLabel:
      typeof parsed.signatureLeftLabel === "string" ? parsed.signatureLeftLabel : presetDefaults.signatureLeftLabel,
    signatureRightLabel:
      typeof parsed.signatureRightLabel === "string" ? parsed.signatureRightLabel : presetDefaults.signatureRightLabel,
  };
}

export function parsePdfTemplateData(rawContent: string, fallbackTitle?: string): PdfTemplateData {
  const base = createPdfTemplatePreset("invoice");
  if (!rawContent || !rawContent.trim()) {
    return fallbackTitle ? { ...base, docTitle: fallbackTitle } : base;
  }
  if (isRawHtmlDocument(rawContent)) {
    return {
      ...base,
      docTitle: fallbackTitle || base.docTitle,
      mode: "custom_html",
      customHtml: rawContent,
    };
  }
  try {
    const parsed = JSON.parse(rawContent) as Partial<PdfTemplateData>;
    if (!parsed || typeof parsed !== "object") {
      return fallbackTitle ? { ...base, docTitle: fallbackTitle } : base;
    }

    if (Array.isArray(parsed.pages) && parsed.pages.length > 0) {
      const normalizedPages: PdfTemplatePage[] = (parsed.pages as unknown[])
        .filter((p): p is Partial<PdfTemplatePage> => Boolean(p && typeof p === "object"))
        .map((p, idx) => {
          const pageName =
            typeof p.name === "string" && p.name.trim() ? p.name.trim() : `第 ${idx + 1} 页`;
          return {
            id: typeof p.id === "string" && p.id.trim() ? p.id.trim() : `page-${idx + 1}`,
            name: pageName,
            data: normalizeSinglePdfPageData(p.data, pageName || fallbackTitle),
          };
        });

      if (normalizedPages.length > 0) {
        const activePage =
          (typeof parsed.activePageId === "string"
            ? normalizedPages.find((p) => p.id === parsed.activePageId)
            : undefined) ?? normalizedPages[0]!;
        return {
          ...activePage.data,
          pages: normalizedPages,
          activePageId: activePage.id,
        };
      }
    }

    return normalizeSinglePdfPageData(parsed, fallbackTitle);
  } catch {
    return fallbackTitle ? { ...base, docTitle: fallbackTitle } : base;
  }
}

const DEFAULT_SCENE_COLORS = ["#0F172A", "#1E3A8A", "#312E81", "#134E4A", "#3F1D2B", "#27272A"];

export function createDefaultMediaStoryboard(title = "未命名媒体分镜"): MediaStoryboardData {
  return {
    version: 1,
    title,
    aspectRatio: "16:9",
    stylePreset: "Apple Keynote Clean",
    fps: 24,
    characters: [
      {
        id: "char-1",
        name: "林汐",
        traits: "短发、银框眼镜、极简深灰针织衫、冷静自信的产品设计师",
        color: "#4F46E5", // character identity (indigo, not product blue)
      },
      {
        id: "char-2",
        name: "Nova AI",
        traits: "柔和液态玻璃光环、温暖微光粒子形态的智能协作助手",
        color: "#7C3AED",
      },
    ],
    renderedVideo: null,
    scenes: [
      {
        id: "scene-1",
        title: "开场镜头 · 产品亮相",
        durationSec: 4,
        shotType: "Wide Establishing",
        visualPrompt: "Minimalist studio lighting on anodized aluminum desk, soft daylight shadows, ultra crisp 4K",
        narration: "欢迎来到新一代多智能体协作空间。",
        assetUrl: null,
        themeColor: "#0F172A",
      },
      {
        id: "scene-2",
        title: "核心演示 · 实时协同",
        durationSec: 6,
        shotType: "Close-up UI Motion",
        visualPrompt: "Smooth macOS glass window transitions, real-time document editing and AI assistant response",
        narration: "文档、表格、画布与媒体导演，在一处无缝流转。",
        assetUrl: null,
        themeColor: "#1E3A8A",
      },
      {
        id: "scene-3",
        title: "尾声定格 · 品牌落版",
        durationSec: 3,
        shotType: "Centered Logo Reveal",
        visualPrompt: "Clean monochrome wordmark fade-in on warm off-white backdrop, subtle studio rim light",
        narration: "3pace — 让团队与 AI 同步前行。",
        assetUrl: null,
        themeColor: "#18181B",
      },
    ],
  };
}

export function createDefaultMediaStoryboardJson(title = "未命名媒体分镜"): string {
  return JSON.stringify(createDefaultMediaStoryboard(title), null, 2);
}

export function parseMediaStoryboard(rawContent: string, fallbackTitle?: string): MediaStoryboardData {
  const base = createDefaultMediaStoryboard(fallbackTitle || "未命名媒体分镜");
  if (!rawContent || !rawContent.trim()) return base;
  try {
    const parsed = JSON.parse(rawContent) as Partial<MediaStoryboardData>;
    if (!parsed || typeof parsed !== "object") return base;
    const aspectRatio =
      parsed.aspectRatio === "9:16" || parsed.aspectRatio === "1:1" || parsed.aspectRatio === "2.39:1"
        ? parsed.aspectRatio
        : "16:9";
    const characters: MediaCharacter[] = Array.isArray(parsed.characters)
      ? parsed.characters
          .filter((c): c is MediaCharacter => Boolean(c && typeof c === "object"))
          .map((c, idx) => ({
            id: typeof c.id === "string" && c.id ? c.id : `char-${idx + 1}`,
            name: typeof c.name === "string" ? c.name : `角色 ${idx + 1}`,
            traits: typeof c.traits === "string" ? c.traits : "",
            color: typeof c.color === "string" && c.color ? c.color : DEFAULT_SCENE_COLORS[idx % DEFAULT_SCENE_COLORS.length]!,
          }))
      : base.characters ?? [];
    const scenes: MediaStoryboardScene[] = Array.isArray(parsed.scenes)
      ? parsed.scenes.map((sc, idx) => ({
          id: typeof sc?.id === "string" && sc.id ? sc.id : `scene-${idx + 1}`,
          title: typeof sc?.title === "string" ? sc.title : `分镜 ${idx + 1}`,
          durationSec: typeof sc?.durationSec === "number" && Number.isFinite(sc.durationSec) ? sc.durationSec : 4,
          shotType: typeof sc?.shotType === "string" ? sc.shotType : "Medium Shot",
          visualPrompt: typeof sc?.visualPrompt === "string" ? sc.visualPrompt : "",
          narration: typeof sc?.narration === "string" ? sc.narration : "",
          assetUrl: typeof sc?.assetUrl === "string" ? sc.assetUrl : null,
          themeColor:
            typeof sc?.themeColor === "string" && sc.themeColor
              ? sc.themeColor
              : DEFAULT_SCENE_COLORS[idx % DEFAULT_SCENE_COLORS.length]!,
        }))
      : base.scenes;
    const renderedVideo: MediaRenderedVideo | null =
      parsed.renderedVideo && typeof parsed.renderedVideo === "object" && typeof parsed.renderedVideo.url === "string"
        ? {
            url: parsed.renderedVideo.url,
            filename: typeof parsed.renderedVideo.filename === "string" ? parsed.renderedVideo.filename : undefined,
            bytes: typeof parsed.renderedVideo.bytes === "number" ? parsed.renderedVideo.bytes : undefined,
            durationSec: typeof parsed.renderedVideo.durationSec === "number" ? parsed.renderedVideo.durationSec : undefined,
            encoder: typeof parsed.renderedVideo.encoder === "string" ? parsed.renderedVideo.encoder : undefined,
            sceneCount: typeof parsed.renderedVideo.sceneCount === "number" ? parsed.renderedVideo.sceneCount : undefined,
            renderedAt: typeof parsed.renderedVideo.renderedAt === "number" ? parsed.renderedVideo.renderedAt : undefined,
          }
        : null;
    return {
      version: 1,
      title: typeof parsed.title === "string" && parsed.title ? parsed.title : fallbackTitle || base.title,
      aspectRatio,
      stylePreset: typeof parsed.stylePreset === "string" ? parsed.stylePreset : base.stylePreset,
      fps: typeof parsed.fps === "number" && Number.isFinite(parsed.fps) ? parsed.fps : 24,
      characters,
      renderedVideo,
      scenes,
    };
  } catch {
    return base;
  }
}

export function getDefaultDocCreatePayload(
  kind: DocKind,
  customTitle?: string,
  projectId?: string | null,
): Partial<DocItem> & { title: string; kind: DocKind } {
  const defaultTitle =
    customTitle ??
    (kind === "folder"
      ? "新建文件夹"
      : kind === "pdf_template"
        ? "商业发票 / 报价单"
        : kind === "media"
          ? "未命名媒体分镜"
          : `未命名${DOC_KIND_LABEL[kind] ?? "文档"}`);

  if (kind === "folder") {
    return {
      title: defaultTitle,
      kind: "folder",
      projectId: projectId ?? null,
      visibility: "private",
      content: "",
    };
  }
  if (kind === "pdf") {
    return {
      title: defaultTitle,
      kind: "pdf",
      projectId: projectId ?? null,
      visibility: "private",
      content: "",
    };
  }
  if (kind === "pdf_template") {
    return {
      title: defaultTitle,
      kind: "pdf_template",
      projectId: projectId ?? null,
      visibility: "private",
      content: createDefaultPdfTemplateJson("invoice"),
    };
  }
  if (kind === "media") {
    return {
      title: defaultTitle,
      kind: "media",
      projectId: projectId ?? null,
      visibility: "private",
      content: createDefaultMediaStoryboardJson(defaultTitle),
    };
  }
  if (kind === "code") {
    return {
      title: customTitle ?? "未命名交互演示",
      kind: "code",
      projectId: projectId ?? null,
      visibility: "private",
      content: `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>3pace Interactive Demo</title>
<style>
  body { margin: 0; min-height: 100vh; display: flex; align-items: center; justify-content: center; font-family: -apple-system, BlinkMacSystemFont, "SF Pro Display", "PingFang SC", sans-serif; background: #F8FAFC; color: #0F172A; }
  .card { background: #fff; border: 1px solid #E2E8F0; border-radius: 18px; padding: 28px 32px; max-width: 440px; text-align: center; box-shadow: 0 12px 32px rgba(15,23,42,0.06); }
  button { margin-top: 16px; border: 0; background: #0F172A; color: #fff; padding: 10px 20px; border-radius: 10px; font-size: 13px; font-weight: 600; cursor: pointer; }
</style>
</head>
<body>
  <div class="card">
    <h2 style="margin:0;font-size:20px;">3pace 实时交互沙箱</h2>
    <p style="margin:8px 0 0;font-size:13.5px;color:#64748B;">支持 HTML / CSS / JS / Canvas / SVG 热更新与 Console 捕获</p>
    <button id="btn">点击计数：<span id="cnt">0</span></button>
  </div>
<script>
  let n = 0;
  document.getElementById("btn").addEventListener("click", () => {
    n += 1;
    document.getElementById("cnt").textContent = String(n);
    console.log("Interactive click:", n);
  });
</script>
</body>
</html>`,
    };
  }
  if (kind === "board") {
    return {
      title: customTitle ?? "未命名白板",
      kind: "board",
      projectId: projectId ?? null,
      visibility: "private",
      boardNodes: [
        { id: "n-1", x: 120, y: 140, w: 168, h: 64, label: "核心目标", sublabel: "流程起点", kind: "pill" },
        { id: "n-2", x: 360, y: 140, w: 176, h: 64, label: "协同模块", sublabel: "方案拆解", kind: "rect" },
        { id: "n-3", x: 610, y: 140, w: 168, h: 64, label: "交付产物", sublabel: "验收上线", kind: "rect" },
      ],
    };
  }
  if (kind === "design") {
    return {
      title: customTitle ?? "未命名 UI 画布",
      kind: "design",
      projectId: projectId ?? null,
      visibility: "private",
      content: `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>UI Canvas</title>
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body { font-family: -apple-system, BlinkMacSystemFont, "SF Pro Display", "PingFang SC", sans-serif; background: #FFFFFF; color: #0F172A; padding: 64px 32px; text-align: center; }
  .eyebrow { display: inline-block; padding: 5px 14px; border-radius: 999px; background: #F1F5F9; color: #334155; font-size: 12px; font-weight: 600; margin-bottom: 18px; }
  h1 { font-size: 46px; font-weight: 750; letter-spacing: -0.03em; line-height: 1.12; }
  p { max-width: 560px; margin: 16px auto 0; font-size: 17px; color: #64748B; line-height: 1.6; }
  .cta { margin-top: 28px; display: inline-block; background: #111111; color: #FFFFFF; border: 0; border-radius: 12px; padding: 12px 26px; font-size: 15px; font-weight: 600; }
</style>
</head>
<body>
  <span class="eyebrow">3pace AI-First UI Canvas</span>
  <h1>点击任意元素实时精调视觉样式</h1>
  <p>支持 Desktop / Tablet / Mobile 视口切换、右侧可视化样式检查器，以及一键复制干净的 HTML/CSS。</p>
  <button class="cta">立即开始设计</button>
</body>
</html>`,
    };
  }
  if (kind === "sheet") {
    return {
      title: defaultTitle,
      kind: "sheet",
      projectId: projectId ?? null,
      visibility: "private",
      sheets: [
        {
          id: "sheet-1",
          title: "Sheet1",
          frozenRows: 0,
          frozenCols: 0,
          colWidths: {},
          rows: [
            [{ raw: "" }, { raw: "" }],
            [{ raw: "" }, { raw: "" }],
          ],
        },
      ],
    };
  }
  return {
    title: defaultTitle,
    kind,
    projectId: projectId ?? null,
    visibility: "private",
  };
}

export function currencySymbol(currency: PdfCurrency): string {
  if (currency === "USD") return "$";
  if (currency === "EUR") return "€";
  return "¥";
}

export function formatMoney(amount: number, currency: PdfCurrency): string {
  const sym = currencySymbol(currency);
  return `${sym}${amount.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export function computePdfTotals(data: PdfTemplateData): {
  subtotal: number;
  taxAmount: number;
  grandTotal: number;
} {
  const subtotal = data.items.reduce((sum, item) => sum + (Number(item.qty) || 0) * (Number(item.unitPrice) || 0), 0);
  const taxRate = Math.max(0, Number(data.taxRate) || 0);
  const taxAmount = (subtotal * taxRate) / 100;
  return { subtotal, taxAmount, grandTotal: subtotal + taxAmount };
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function nl2br(raw: string): string {
  return escapeHtml(raw).replace(/\r?\n/g, "<br/>");
}

export function buildPdfTemplateHtml(data: PdfTemplateData): string {
  if (data.mode === "custom_html" && typeof data.customHtml === "string" && data.customHtml.trim()) {
    return sanitizeCustomPdfHtml(data.customHtml);
  }
  const isWeekly = data.preset === "weekly_report";
  const { subtotal, taxAmount, grandTotal } = computePdfTotals(data);
  const pageOrient = data.landscape ? "landscape" : "portrait";

  const rowsHtml = data.items
    .map((item, idx) => {
      const lineTotal = (Number(item.qty) || 0) * (Number(item.unitPrice) || 0);
      if (isWeekly) {
        const pct = Math.max(0, Math.min(100, Math.round(Number(item.qty) || 0)));
        return `
          <tr>
            <td class="num col-idx">${idx + 1}</td>
            <td>
              <div class="item-name">${escapeHtml(item.name || "—")}</div>
              ${item.spec ? `<div class="item-spec">${escapeHtml(item.spec)}</div>` : ""}
            </td>
            <td class="num" style="width:120px;text-align:right;font-weight:600;">${pct}%</td>
          </tr>`;
      }
      return `
        <tr>
          <td class="num col-idx">${idx + 1}</td>
          <td>
            <div class="item-name">${escapeHtml(item.name || "—")}</div>
            ${item.spec ? `<div class="item-spec">${escapeHtml(item.spec)}</div>` : ""}
          </td>
          <td class="num right">${item.qty}</td>
          <td class="num right">${escapeHtml(formatMoney(item.unitPrice, data.currency))}</td>
          <td class="num right strong">${escapeHtml(formatMoney(lineTotal, data.currency))}</td>
        </tr>`;
    })
    .join("");

  const totalsHtml = isWeekly
    ? ""
    : `
      <div class="totals-wrap">
        <div class="totals-box">
          <div class="totals-row">
            <span>小计 Subtotal</span>
            <span class="num">${escapeHtml(formatMoney(subtotal, data.currency))}</span>
          </div>
          ${
            data.taxRate > 0
              ? `<div class="totals-row">
                  <span>税费 Tax (${data.taxRate}%)</span>
                  <span class="num">${escapeHtml(formatMoney(taxAmount, data.currency))}</span>
                </div>`
              : ""
          }
          <div class="totals-row grand">
            <span>总计 Total</span>
            <span class="num">${escapeHtml(formatMoney(grandTotal, data.currency))}</span>
          </div>
        </div>
      </div>`;

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8" />
<title>${escapeHtml(data.docTitle || "3pace PDF")}</title>
<style>
  @page {
    size: A4 ${pageOrient};
    margin: 0;
  }
  * { box-sizing: border-box; }
  html, body {
    margin: 0;
    padding: 0;
    background: #ffffff;
    color: #111827;
    font-family: "PingFang SC", -apple-system, BlinkMacSystemFont, "SF Pro Text", "Helvetica Neue", sans-serif;
    -webkit-print-color-adjust: exact;
    print-color-adjust: exact;
  }
  .page {
    width: ${data.landscape ? "297mm" : "210mm"};
    min-height: ${data.landscape ? "210mm" : "297mm"};
    padding: 18mm 18mm 16mm 18mm;
    display: flex;
    flex-direction: column;
    justify-content: space-between;
  }
  .header {
    display: flex;
    justify-content: space-between;
    align-items: flex-start;
    padding-bottom: 14px;
    border-bottom: 1.5px solid #111827;
  }
  .subtitle {
    font-size: 9.5px;
    letter-spacing: 0.14em;
    font-weight: 600;
    color: #6B7280;
    text-transform: uppercase;
  }
  .title {
    margin: 4px 0 0 0;
    font-size: 24px;
    font-weight: 700;
    letter-spacing: -0.02em;
    color: #111827;
  }
  .meta {
    text-align: right;
    font-size: 11px;
    line-height: 1.65;
    color: #374151;
    font-variant-numeric: tabular-nums;
  }
  .meta-no {
    font-size: 13px;
    font-weight: 650;
    color: #111827;
  }
  .parties {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 20px;
    margin-top: 18px;
    padding: 12px 14px;
    background: #F9FAFB;
    border: 0.5px solid #E5E7EB;
    border-radius: 8px;
  }
  .party-label {
    font-size: 10px;
    font-weight: 600;
    color: #6B7280;
    letter-spacing: 0.04em;
    margin-bottom: 4px;
  }
  .party-name {
    font-size: 13px;
    font-weight: 600;
    color: #111827;
    margin-bottom: 3px;
  }
  .party-meta {
    font-size: 11px;
    color: #4B5563;
    line-height: 1.5;
  }
  .summary-box {
    margin-top: 16px;
    padding: 12px 14px;
    border-left: 2.5px solid #111827;
    background: #FAFAFA;
    font-size: 11.5px;
    line-height: 1.7;
    color: #374151;
  }
  table {
    width: 100%;
    border-collapse: collapse;
    margin-top: 18px;
    font-size: 11.5px;
  }
  thead th {
    text-align: left;
    padding: 8px 10px;
    background: #F3F4F6;
    border-top: 0.75px solid #D1D5DB;
    border-bottom: 0.75px solid #D1D5DB;
    font-size: 10.5px;
    font-weight: 600;
    color: #374151;
  }
  tbody td {
    padding: 9px 10px;
    border-bottom: 0.5px solid #E5E7EB;
    vertical-align: top;
    color: #1F2937;
  }
  .col-idx { width: 32px; color: #9CA3AF; }
  .item-name { font-weight: 550; color: #111827; }
  .item-spec { font-size: 10.5px; color: #6B7280; margin-top: 2px; line-height: 1.45; }
  .num { font-variant-numeric: tabular-nums; }
  .right { text-align: right; }
  .strong { font-weight: 600; color: #111827; }
  .totals-wrap {
    display: flex;
    justify-content: flex-end;
    margin-top: 14px;
  }
  .totals-box {
    width: 240px;
    font-size: 11.5px;
  }
  .totals-row {
    display: flex;
    justify-content: space-between;
    padding: 5px 0;
    color: #4B5563;
  }
  .totals-row.grand {
    margin-top: 4px;
    padding-top: 8px;
    border-top: 1.25px solid #111827;
    font-size: 14px;
    font-weight: 700;
    color: #111827;
  }
  .notes {
    margin-top: 20px;
    padding-top: 12px;
    border-top: 0.5px solid #E5E7EB;
    font-size: 10.5px;
    line-height: 1.65;
    color: #6B7280;
  }
  .notes-title {
    font-weight: 600;
    color: #374151;
    margin-bottom: 4px;
  }
  .signatures {
    margin-top: 28px;
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 48px;
  }
  .sig-col {
    padding-top: 34px;
    border-bottom: 0.75px solid #9CA3AF;
    font-size: 10.5px;
    color: #6B7280;
    display: flex;
    justify-content: space-between;
    padding-bottom: 4px;
  }
  .footer-bar {
    margin-top: 20px;
    padding-top: 8px;
    border-top: 0.5px solid #F3F4F6;
    display: flex;
    justify-content: space-between;
    font-size: 9.5px;
    color: #9CA3AF;
  }
</style>
</head>
<body>
  <div class="page">
    <div>
      <div class="header">
        <div>
          <div class="subtitle">${escapeHtml(data.docSubtitle || "DOCUMENT")}</div>
          <h1 class="title">${escapeHtml(data.docTitle || "未命名模板")}</h1>
        </div>
        <div class="meta">
          <div class="meta-no">${escapeHtml(data.docNo || "")}</div>
          <div>签发日期：${escapeHtml(data.issueDate || "")}</div>
          ${data.dueDate ? `<div>${isWeekly ? "下周节点" : "截止 / 有效期"}：${escapeHtml(data.dueDate)}</div>` : ""}
        </div>
      </div>

      <div class="parties">
        <div>
          <div class="party-label">${isWeekly ? "汇报团队 / 发起方" : "开票 / 发起方 FROM"}</div>
          <div class="party-name">${escapeHtml(data.issuerName || "—")}</div>
          <div class="party-meta">${nl2br(data.issuerMeta || "")}</div>
        </div>
        <div>
          <div class="party-label">${isWeekly ? "抄送 / 审阅方" : "客户 / 接收方 TO"}</div>
          <div class="party-name">${escapeHtml(data.recipientName || "—")}</div>
          <div class="party-meta">${nl2br(data.recipientMeta || "")}</div>
        </div>
      </div>

      ${data.summaryText.trim() ? `<div class="summary-box">${nl2br(data.summaryText.trim())}</div>` : ""}

      <table>
        <thead>
          <tr>
            <th class="col-idx">#</th>
            <th>${isWeekly ? "重点事项 / 交付模块" : "项目名称与规格描述"}</th>
            ${
              isWeekly
                ? `<th class="right" style="width:120px;">完成进度</th>`
                : `<th class="right" style="width:68px;">数量</th>
                   <th class="right" style="width:108px;">单价</th>
                   <th class="right" style="width:116px;">小计</th>`
            }
          </tr>
        </thead>
        <tbody>${rowsHtml}</tbody>
      </table>

      ${totalsHtml}

      ${
        data.notes.trim()
          ? `<div class="notes">
              <div class="notes-title">备注说明</div>
              <div>${nl2br(data.notes.trim())}</div>
            </div>`
          : ""
      }
    </div>

    <div>
      <div class="signatures">
        <div class="sig-col">
          <span>${escapeHtml(data.signatureLeftLabel || "甲方签章")}</span>
          <span>日期：____ / __ / __</span>
        </div>
        <div class="sig-col">
          <span>${escapeHtml(data.signatureRightLabel || "乙方签章")}</span>
          <span>日期：____ / __ / __</span>
        </div>
      </div>
      <div class="footer-bar">
        <span>Generated by 3pace Vector PDF Studio</span>
        <span class="num">${escapeHtml(data.docNo)}</span>
      </div>
    </div>
  </div>
</body>
</html>`;
}

function extractHtmlHeadStylesAndBody(html: string): { styles: string[]; bodyHtml: string } {
  const styles: string[] = [];
  const styleRe = /<style\b[^>]*>([\s\S]*?)<\/style>/gi;
  let match: RegExpExecArray | null = null;
  while ((match = styleRe.exec(html)) !== null) {
    const css = (match[1] ?? "").trim();
    if (css) styles.push(css);
  }
  const bodyMatch = /<body\b[^>]*>([\s\S]*?)<\/body>/i.exec(html);
  const bodyHtml = bodyMatch ? (bodyMatch[1] ?? "").trim() : html.replace(styleRe, "").trim();
  return { styles, bodyHtml };
}

export function buildMultiPagePdfTemplateHtml(pages: PdfTemplatePage[]): string {
  if (!Array.isArray(pages) || pages.length === 0) {
    return buildPdfTemplateHtml(createPdfTemplatePreset("invoice"));
  }
  if (pages.length === 1) {
    return buildPdfTemplateHtml(pages[0]!.data);
  }

  const firstPage = pages[0]!;
  const pageOrient = firstPage.data.landscape ? "landscape" : "portrait";
  const seenStyles = new Set<string>();
  const collectedStyles: string[] = [];
  const pageSections: string[] = [];

  for (const page of pages) {
    const singleHtml = buildPdfTemplateHtml(page.data);
    const { styles, bodyHtml } = extractHtmlHeadStylesAndBody(singleHtml);
    for (const css of styles) {
      if (!seenStyles.has(css)) {
        seenStyles.add(css);
        collectedStyles.push(css);
      }
    }
    pageSections.push(
      `<section class="tp-multi-pdf-page" data-page-id="${escapeHtml(page.id)}" data-page-name="${escapeHtml(page.name)}">\n${bodyHtml}\n</section>`,
    );
  }

  const docTitle = firstPage.data.docTitle || firstPage.name || "3pace Multi-Page PDF";

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8" />
<title>${escapeHtml(docTitle)}</title>
${collectedStyles.map((css) => `<style>\n${css}\n</style>`).join("\n")}
<style>
  @page {
    size: A4 ${pageOrient};
    margin: 0;
  }
  html, body {
    margin: 0;
    padding: 0;
    background: #ffffff;
    -webkit-print-color-adjust: exact;
    print-color-adjust: exact;
  }
  .tp-multi-pdf-page {
    page-break-after: always;
    break-after: page;
  }
  .tp-multi-pdf-page:last-child {
    page-break-after: auto;
    break-after: auto;
  }
</style>
</head>
<body>
${pageSections.join("\n")}
</body>
</html>`;
}

export function buildMarkdownPrintHtml(title: string, markdown: string): string {
  // Clean vector HTML rendering of Markdown for Electron printToPDF & server export-pdf
  const lines = markdown.replace(/\r\n/g, "\n").split("\n");
  const htmlBlocks: string[] = [];

  const renderInline = (raw: string): string => {
    let s = escapeHtml(raw);
    s = s.replace(/`([^`]+)`/g, "<code>$1</code>");
    s = s.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
    s = s.replace(/~~([^~]+)~~/g, "<del>$1</del>");
    s = s.replace(/\*([^*\s][^*]*)\*/g, "<em>$1</em>");
    s = s.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2">$1</a>');
    return s;
  };

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? "";
    const fence = /^\s*```([\w+-]*)\s*$/.exec(line);
    if (fence) {
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length && !/^\s*```/.test(lines[i] ?? "")) {
        codeLines.push(lines[i] ?? "");
        i += 1;
      }
      htmlBlocks.push(`<pre><code>${escapeHtml(codeLines.join("\n"))}</code></pre>`);
      continue;
    }

    if (line.includes("|") && i + 1 < lines.length && /^[\s|:-]+$/.test(lines[i + 1] ?? "") && (lines[i + 1] ?? "").includes("-")) {
      const splitRow = (r: string) =>
        r
          .trim()
          .replace(/^\|/, "")
          .replace(/\|$/, "")
          .split("|")
          .map((c) => c.trim());
      const headers = splitRow(line);
      i += 2;
      const bodyRows: string[][] = [];
      while (i < lines.length && (lines[i] ?? "").includes("|") && (lines[i] ?? "").trim() !== "") {
        bodyRows.push(splitRow(lines[i] ?? ""));
        i += 1;
      }
      i -= 1;
      htmlBlocks.push(
        `<table><thead><tr>${headers.map((h) => `<th>${renderInline(h)}</th>`).join("")}</tr></thead><tbody>${bodyRows
          .map((r) => `<tr>${headers.map((_, ci) => `<td>${renderInline(r[ci] ?? "")}</td>`).join("")}</tr>`)
          .join("")}</tbody></table>`,
      );
      continue;
    }

    const h = /^(#{1,4})\s+(.*)$/.exec(line);
    if (h?.[1]) {
      const lvl = h[1].length;
      htmlBlocks.push(`<h${lvl}>${renderInline(h[2] ?? "")}</h${lvl}>`);
      continue;
    }

    if (/^\s*(?:(?:-\s*){3,}|(?:\*\s*){3,})$/.test(line)) {
      htmlBlocks.push("<hr/>");
      continue;
    }

    const bq = /^\s*>\s?(.*)$/.exec(line);
    if (bq) {
      const qLines = [bq[1] ?? ""];
      while (i + 1 < lines.length && /^\s*>\s?/.test(lines[i + 1] ?? "")) {
        i += 1;
        qLines.push((lines[i] ?? "").replace(/^\s*>\s?/, ""));
      }
      htmlBlocks.push(`<blockquote>${qLines.map(renderInline).join("<br/>")}</blockquote>`);
      continue;
    }

    if (/^\s*[-*+]\s+\[[ xX]\]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length) {
        const m = /^\s*[-*+]\s+\[([ xX])\]\s+(.*)$/.exec(lines[i] ?? "");
        if (!m) break;
        const checked = m[1]?.toLowerCase() === "x";
        items.push(`<div class="chk">${checked ? "☑" : "☐"} <span>${renderInline(m[2] ?? "")}</span></div>`);
        i += 1;
      }
      i -= 1;
      htmlBlocks.push(`<div class="chk-list">${items.join("")}</div>`);
      continue;
    }

    if (/^\s*[-*+]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length) {
        const m = /^\s*[-*+]\s+(.*)$/.exec(lines[i] ?? "");
        if (!m || /^\[[ xX]\]\s+/.test(m[1] ?? "")) break;
        items.push(`<li>${renderInline(m[1] ?? "")}</li>`);
        i += 1;
      }
      i -= 1;
      htmlBlocks.push(`<ul>${items.join("")}</ul>`);
      continue;
    }

    if (/^\s*\d+[.)]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length) {
        const m = /^\s*\d+[.)]\s+(.*)$/.exec(lines[i] ?? "");
        if (!m) break;
        items.push(`<li>${renderInline(m[1] ?? "")}</li>`);
        i += 1;
      }
      i -= 1;
      htmlBlocks.push(`<ol>${items.join("")}</ol>`);
      continue;
    }

    if (!line.trim()) continue;
    htmlBlocks.push(`<p>${renderInline(line)}</p>`);
  }

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8" />
<title>${escapeHtml(title || "文档")}</title>
<style>
  @page { size: A4 portrait; margin: 18mm 18mm 18mm 18mm; }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    color: #111827;
    background: #ffffff;
    font-family: "PingFang SC", -apple-system, BlinkMacSystemFont, "SF Pro Text", sans-serif;
    font-size: 13.5px;
    line-height: 1.78;
    -webkit-print-color-adjust: exact;
    print-color-adjust: exact;
  }
  .doc-header {
    padding-bottom: 12px;
    margin-bottom: 18px;
    border-bottom: 1px solid #E5E7EB;
  }
  .doc-title {
    margin: 0;
    font-size: 22px;
    font-weight: 700;
    letter-spacing: -0.02em;
  }
  h1 { font-size: 20px; font-weight: 700; margin: 20px 0 8px; }
  h2 { font-size: 16.5px; font-weight: 650; margin: 16px 0 6px; }
  h3 { font-size: 14.5px; font-weight: 600; margin: 14px 0 4px; }
  h4 { font-size: 13.5px; font-weight: 600; margin: 12px 0 4px; }
  p { margin: 6px 0; color: #1F2937; }
  ul, ol { margin: 8px 0; padding-left: 22px; }
  li { margin: 3px 0; }
  blockquote {
    margin: 10px 0;
    padding: 8px 14px;
    border-left: 3px solid #111111;
    background: #F8F9FA;
    color: #4B5563;
  }
  code {
    font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
    font-size: 0.88em;
    background: #F1F3F4;
    padding: 1px 4px;
    border-radius: 4px;
  }
  pre {
    margin: 10px 0;
    padding: 12px 14px;
    background: #F8F9FA;
    border: 1px solid #E5E7EB;
    border-radius: 6px;
    overflow-x: auto;
  }
  pre code { background: transparent; padding: 0; font-size: 12px; line-height: 1.55; }
  table { width: 100%; border-collapse: collapse; margin: 12px 0; font-size: 12.5px; }
  th, td { border: 1px solid #E5E7EB; padding: 7px 10px; text-align: left; }
  th { background: #F8F9FA; font-weight: 600; }
  hr { border: 0; border-top: 1px solid #E5E7EB; margin: 16px 0; }
  .chk-list { margin: 8px 0; }
  .chk { margin: 3px 0; }
</style>
</head>
<body>
  <div class="doc-header">
    <h1 class="doc-title">${escapeHtml(title || "未命名文档")}</h1>
  </div>
  ${htmlBlocks.join("\n")}
</body>
</html>`;
}

export function buildSlidesPrintHtml(title: string, slides: SlidePage[]): string {
  const pagesHtml = slides
    .map((sl, idx) => {
      const bulletsHtml = (sl.bullets ?? [])
        .filter((b) => b.trim().length > 0)
        .map((b) => `<li><span class="dot"></span><span>${escapeHtml(b)}</span></li>`)
        .join("");
      return `<section class="slide-page">
  <div class="slide-top">
    <div class="slide-kicker">${escapeHtml(title || "3pace Deck")}</div>
    <div class="slide-num">${String(idx + 1).padStart(2, "0")} / ${String(slides.length).padStart(2, "0")}</div>
  </div>
  <div class="slide-body">
    <h1>${escapeHtml(sl.title || `幻灯片 ${idx + 1}`)}</h1>
    ${sl.subtitle ? `<p class="subtitle">${escapeHtml(sl.subtitle)}</p>` : ""}
    ${bulletsHtml ? `<ul class="bullets">${bulletsHtml}</ul>` : ""}
  </div>
  <div class="slide-footer">
    <span>3pace Programmable Deck</span>
    <span>16:9 Vector PDF</span>
  </div>
</section>`;
    })
    .join("\n");

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8" />
<title>${escapeHtml(title || "演示文稿")}</title>
<style>
  @page { size: 297mm 167mm; margin: 0; }
  * { box-sizing: border-box; }
  html, body {
    margin: 0;
    padding: 0;
    background: #ffffff;
    color: #0F172A;
    font-family: "PingFang SC", -apple-system, BlinkMacSystemFont, "SF Pro Display", "Segoe UI", sans-serif;
    -webkit-print-color-adjust: exact;
    print-color-adjust: exact;
  }
  .slide-page {
    width: 297mm;
    height: 167mm;
    padding: 18mm 22mm 14mm;
    display: flex;
    flex-direction: column;
    justify-content: space-between;
    background: linear-gradient(180deg, #FFFFFF 0%, #F8FAFC 100%);
    page-break-after: always;
    break-after: page;
    position: relative;
    overflow: hidden;
  }
  .slide-page:last-child {
    page-break-after: auto;
    break-after: auto;
  }
  .slide-top {
    display: flex;
    justify-content: space-between;
    align-items: center;
    font-size: 11px;
    letter-spacing: 0.08em;
    text-transform: uppercase;
    color: #64748B;
  }
  .slide-num {
    font-variant-numeric: tabular-nums;
    font-weight: 600;
  }
  .slide-body {
    flex: 1;
    display: flex;
    flex-direction: column;
    justify-content: center;
    padding: 8mm 0;
  }
  h1 {
    margin: 0;
    font-size: 38px;
    line-height: 1.18;
    font-weight: 700;
    letter-spacing: -0.025em;
    color: #0F172A;
  }
  .subtitle {
    margin: 12px 0 0;
    font-size: 18px;
    line-height: 1.5;
    color: #475569;
  }
  .bullets {
    list-style: none;
    margin: 26px 0 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 13px;
  }
  .bullets li {
    display: flex;
    align-items: flex-start;
    gap: 12px;
    font-size: 17px;
    line-height: 1.6;
    color: #1E293B;
  }
  .bullets .dot {
    width: 7px;
    height: 7px;
    margin-top: 10px;
    border-radius: 999px;
    background: #0F172A;
    flex-shrink: 0;
  }
  .slide-footer {
    display: flex;
    justify-content: space-between;
    align-items: center;
    padding-top: 10px;
    border-top: 1px solid #E2E8F0;
    font-size: 10.5px;
    color: #94A3B8;
  }
</style>
</head>
<body>
${pagesHtml}
</body>
</html>`;
}

export async function exportHtmlAsVectorPdf(options: {
  docId: string;
  html: string;
  landscape?: boolean;
  filename: string;
  /** template HTML: the Electron print window runs it with JavaScript off and a network fence */
  isolated?: boolean;
}): Promise<{
  ok: boolean;
  savedPath?: string;
  url?: string;
  engine?: string;
  canceled?: boolean;
  error?: string;
}> {
  const safeName = `${(options.filename || "document").trim().replace(/\.pdf$/i, "")}.pdf`;
  const printBridge = window.threePaceDesktop?.printToPdf ?? window.threePace?.printToPdf;

  if (typeof printBridge === "function") {
    try {
      const res = await printBridge({
        html: options.html,
        landscape: Boolean(options.landscape),
        filename: safeName,
        ...(options.isolated ? { isolated: true } : {}),
      });
      if (res?.ok) {
        return { ok: true, savedPath: res.savedPath, engine: "electron-printToPDF" };
      }
      if (res?.canceled) {
        return { ok: false, canceled: true };
      }
    } catch {
      // Fall through to server export-pdf API
    }
  }

  try {
    const res = await fetch(`${API_ORIGIN}/api/docs/${encodeURIComponent(options.docId)}/export-pdf`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        html: options.html,
        landscape: Boolean(options.landscape),
        filename: safeName,
        ...(options.isolated ? { isolated: true } : {}),
      }),
    });
    if (res.ok) {
      const data = (await res.json()) as { ok?: boolean; filename?: string; url?: string; engine?: string; error?: string };
      if (data?.ok && data.url) {
        const downloadUrl = data.url.startsWith("http") ? data.url : `${API_ORIGIN}${data.url}`;
        const a = document.createElement("a");
        a.href = downloadUrl;
        a.download = data.filename || safeName;
        a.target = "_blank";
        a.rel = "noopener noreferrer";
        a.click();
        return { ok: true, url: downloadUrl, engine: data.engine || "server" };
      }
      return { ok: false, error: data?.error || "服务端 PDF 导出失败" };
    }
    return { ok: false, error: `服务端返回 HTTP ${res.status}` };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "无法连接本机导出服务" };
  }
}
