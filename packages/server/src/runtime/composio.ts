import { execFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import type { ComposioAccountSlot, McpServerItem } from "@3pace/shared";
import type { ThreePaceStore } from "../db.ts";
import { makeId } from "../permissions.ts";
import { loadVaultKeys } from "./settings-store.ts";

const execFileAsync = promisify(execFile);
const LOCAL_MAC_USER_ID = "local_macos";

interface LocalMacAppleAppSpec {
  appName: string;
  displayName: string;
  probeScript: string;
  unit: string;
}

const LOCAL_MAC_APPLE_APPS: Record<string, LocalMacAppleAppSpec> = {
  apple_mail: {
    appName: "Mail",
    displayName: "Apple 邮件 (Mail.app)",
    probeScript: 'tell application "Mail" to count of mailboxes',
    unit: "个邮箱",
  },
  apple_calendar: {
    appName: "Calendar",
    displayName: "Apple 日历 (Calendar.app)",
    probeScript: 'tell application "Calendar" to count of calendars',
    unit: "个日历",
  },
  apple_notes: {
    appName: "Notes",
    displayName: "Apple 备忘录 (Notes.app)",
    probeScript: 'tell application "Notes" to count of folders',
    unit: "个文件夹",
  },
  apple_reminders: {
    appName: "Reminders",
    displayName: "Apple 提醒事项 (Reminders.app)",
    probeScript: 'tell application "Reminders" to count of lists',
    unit: "个列表",
  },
};

export function isLocalMacAppleSlug(rawSlug: string): boolean {
  const clean = canonicalizeToolkitSlug(rawSlug);
  return clean in LOCAL_MAC_APPLE_APPS;
}

function isLocalMacSlot(slot: Pick<ComposioAccountSlot, "appSlug" | "userId">): boolean {
  return slot.userId === LOCAL_MAC_USER_ID || isLocalMacAppleSlug(slot.appSlug);
}

export type ComposioCategory =
  | "谷歌套件"
  | "办公协作"
  | "研发设计"
  | "社交消息"
  | "商业财务"
  | "AI 与检索"
  | "数据与云";

export interface CuratedComposioApp {
  slug: string;
  name: string;
  category: ComposioCategory;
  description: string;
}

export interface ComposioAccountSummary extends ComposioAccountSlot {
  alias?: string;
}

export interface ComposioAppStatus extends CuratedComposioApp {
  connected: boolean;
  pending: boolean;
  status: string;
  accounts: ComposioAccountSummary[];
}

export interface ComposioStatusPayload {
  ok: true;
  configured: boolean;
  keyHint: string | null;
  mcpUrl: string | null;
  apps: ComposioAppStatus[];
  error?: string;
  offline?: boolean;
}

export interface ComposioPersistedConfig {
  apiKey?: string;
  userId: string;
  sessionId?: string;
  mcpUrl?: string;
  accountSlots?: ComposioAccountSlot[];
}

export type ComposioConfig = ComposioPersistedConfig;

export const COMPOSIO_MCP_SERVER_ID = "mcp_composio_router";
export const COMPOSIO_MCP_SERVER_NAME = "Composio Connected Apps";

export const CURATED_APPS: readonly CuratedComposioApp[] = [
  // Google Suite (谷歌套件) — 12
  { slug: "gmail", name: "Gmail", category: "谷歌套件", description: "收发邮件、检索收件箱会话与自动起草回复" },
  { slug: "googlecalendar", name: "Google Calendar", category: "谷歌套件", description: "查看日程安排、创建会议邀请与空闲时段协调" },
  { slug: "googlesheets", name: "Google Sheets", category: "谷歌套件", description: "读写云端电子表格、批量追加数据与同步公式" },
  { slug: "googledocs", name: "Google Docs", category: "谷歌套件", description: "创建、读取与结构化更新云端协作文档" },
  { slug: "googledrive", name: "Google Drive", category: "谷歌套件", description: "检索云盘目录、管理文件权限与跨目录归档" },
  { slug: "youtube", name: "YouTube", category: "谷歌套件", description: "查询频道视频、字幕文稿、播放列表与数据表现" },
  { slug: "googleslides", name: "Google Slides", category: "谷歌套件", description: "生成与编辑在线演示幻灯片、版式母版与演讲备注" },
  { slug: "googlemeet", name: "Google Meet", category: "谷歌套件", description: "创建在线视频会议室、同步参会链接与会议纪要" },
  { slug: "googletasks", name: "Google Tasks", category: "谷歌套件", description: "管理个人待办清单、截止日期提醒与子任务状态" },
  { slug: "googlephotos", name: "Google Photos", category: "谷歌套件", description: "检索云端相册媒体资产、按标签归档与整理图集" },
  { slug: "google_analytics", name: "Google Analytics", category: "谷歌套件", description: "拉取站点流量漏斗、转化指标与活跃留存报表" },
  { slug: "google_maps", name: "Google Maps", category: "谷歌套件", description: "地理编码查询、路线距离规划与周边地点检索" },

  // Productivity (办公协作) — 17
  { slug: "notion", name: "Notion", category: "办公协作", description: "检索知识库页面、同步笔记块与读写数据库条目" },
  { slug: "airtable", name: "Airtable", category: "办公协作", description: "查询多维数据表视图、筛选记录与自动化字段更新" },
  { slug: "dropbox", name: "Dropbox", category: "办公协作", description: "同步云端文件夹、搜索共享文件与生成访问链接" },
  { slug: "asana", name: "Asana", category: "办公协作", description: "追踪项目任务、更新负责人节点与同步里程碑进度" },
  { slug: "trello", name: "Trello", category: "办公协作", description: "读取看板列表、移动任务卡片与管理检查清单" },
  { slug: "clickup", name: "ClickUp", category: "办公协作", description: "管理空间任务层级、冲刺面板、工时记录与文档" },
  { slug: "monday", name: "monday.com", category: "办公协作", description: "读写团队项目工作板、自定义状态列与时间线" },
  { slug: "todoist", name: "Todoist", category: "办公协作", description: "高效捕获日常任务、设置优先级标签与周期提醒" },
  { slug: "coda", name: "Coda", category: "办公协作", description: "读写交互式文档表格、自动化按钮与团队知识空间" },
  { slug: "box", name: "Box", category: "办公协作", description: "企业级云存储文件检索、权限管控与审阅协作" },
  { slug: "one_drive", name: "Microsoft OneDrive", category: "办公协作", description: "同步微软云盘文档目录、共享链接与跨端备份" },
  { slug: "outlook", name: "Microsoft Outlook", category: "办公协作", description: "收发企业邮箱信件、同步 Outlook 日历与联系人" },
  { slug: "confluence", name: "Confluence", category: "办公协作", description: "检索团队 Wiki 空间文档、撰写技术方案与评论协作" },
  { slug: "calendly", name: "Calendly", category: "办公协作", description: "读取外部预约排期、确认访客时段与变更通知" },
  { slug: "cal", name: "Cal.com", category: "办公协作", description: "管理开源日程预约链接、团队空闲时段与会议确认" },
  { slug: "fireflies", name: "Fireflies.ai", category: "办公协作", description: "拉取 AI 会议转写全文、行动项摘要与发言人记录" },
  { slug: "miro", name: "Miro", category: "办公协作", description: "读取无限白板便签、架构脑图节点与团队头脑风暴" },

  // Dev & Design (研发设计) — 13
  { slug: "github", name: "GitHub", category: "研发设计", description: "管理仓库 Issue、审查 Pull Request、查看提交与评论" },
  { slug: "linear", name: "Linear", category: "研发设计", description: "同步研发需求单、迭代周期状态与自动分派任务" },
  { slug: "jira", name: "Jira", category: "研发设计", description: "查询敏捷看板工单、更新流转状态与编写缺陷跟进" },
  { slug: "figma", name: "Figma", category: "研发设计", description: "读取设计稿文件树、组件节点元数据与评审评论" },
  { slug: "sentry", name: "Sentry", category: "研发设计", description: "拉取线上异常堆栈、错误频次趋势与告警事件状态" },
  { slug: "posthog", name: "PostHog", category: "研发设计", description: "查询产品漏斗分析、事件洞察、实验开关与用户分群" },
  { slug: "gitlab", name: "GitLab", category: "研发设计", description: "管理 Merge Request、CI/CD 流水线运行状态与代码库" },
  { slug: "bitbucket", name: "Bitbucket", category: "研发设计", description: "检索团队代码分支、Pull Request 评审与构建状态" },
  { slug: "pagerduty", name: "PagerDuty", category: "研发设计", description: "响应线上值班告警、升级事件单与值守排班查询" },
  { slug: "datadog", name: "Datadog", category: "研发设计", description: "查询基础设施监控指标、APM 链路追踪与日志告警" },
  { slug: "circleci", name: "CircleCI", category: "研发设计", description: "追踪持续集成构建作业、测试报告与流水线重试" },
  { slug: "webflow", name: "Webflow", category: "研发设计", description: "管理视觉建站 CMS 内容集合、页面发布与表单数据" },
  { slug: "canva", name: "Canva", category: "研发设计", description: "创建与导出品牌海报、社媒配图与演示视觉模板" },

  // Messaging & Social (社交消息) — 10
  { slug: "slack", name: "Slack", category: "社交消息", description: "读取工作区频道讨论、检索历史消息与发送团队摘要" },
  { slug: "discord", name: "Discord", category: "社交消息", description: "管理社区服务器频道、读取讨论串与推送通知消息" },
  { slug: "whatsapp", name: "WhatsApp", category: "社交消息", description: "通过商业会话接口发送客户通知、模板消息与跟进" },
  { slug: "twitter", name: "X / Twitter", category: "社交消息", description: "检索时间线动态、发布推文串与监测互动提及" },
  { slug: "reddit", name: "Reddit", category: "社交消息", description: "浏览社区版块热帖、检索行业讨论与跟进评论动态" },
  { slug: "linkedin", name: "LinkedIn", category: "社交消息", description: "发布职场专栏动态、管理机构主页与检索商业人脉" },
  { slug: "microsoft_teams", name: "Microsoft Teams", category: "社交消息", description: "同步企业团队频道消息、在线会议通知与协作卡片" },
  { slug: "zoom", name: "Zoom", category: "社交消息", description: "创建云视频会议、拉取云录制摘要与参会人员名单" },
  { slug: "intercom", name: "Intercom", category: "社交消息", description: "处理客户在线咨询会话、工单流转与帮助中心文章" },
  { slug: "hackernews", name: "Hacker News", category: "社交消息", description: "追踪科技社区热榜、前沿开源讨论与评论趋势" },

  // Business & Finance (商业财务) — 16
  { slug: "stripe", name: "Stripe", category: "商业财务", description: "查询收款订单、订阅账单、客户流水与退款状态" },
  { slug: "hubspot", name: "HubSpot", category: "商业财务", description: "同步 CRM 客户档案、销售线索漏斗与跟进记录" },
  { slug: "salesforce", name: "Salesforce", category: "商业财务", description: "检索企业客户商机、联系人记录与销售阶段报表" },
  { slug: "attio", name: "Attio CRM", category: "商业财务", description: "管理新一代关系型 CRM 客户对象、交易管道与互动笔记" },
  { slug: "zoho", name: "Zoho CRM", category: "商业财务", description: "同步企业销售线索、商机阶段跟进与客户联系记录" },
  { slug: "zoho_books", name: "Zoho Books", category: "商业财务", description: "管理云端财务记账、客户发票对账与费用报表" },
  { slug: "docusign", name: "DocuSign", category: "商业财务", description: "发起电子合同签署流程、追踪信封状态与归档协议" },
  { slug: "apollo", name: "Apollo.io", category: "商业财务", description: "检索 B2B 潜在客户画像、企业联系方式与外呼序列" },
  { slug: "klaviyo", name: "Klaviyo", category: "商业财务", description: "管理电商邮件与短信自动化营销流、受众分群与转化" },
  { slug: "shopify", name: "Shopify", category: "商业财务", description: "管理独立站商品库存、跨境订单履约与客户记录" },
  { slug: "xero", name: "Xero", category: "商业财务", description: "同步跨境企业银行对账单、多币种发票与税务摘要" },
  { slug: "zendesk", name: "Zendesk", category: "商业财务", description: "跟进售后客服工单、SLA 响应进度与客户满意度" },
  { slug: "pipedrive", name: "Pipedrive", category: "商业财务", description: "管理销售管道阶段、客户交易跟进与业绩预测" },
  { slug: "freshdesk", name: "Freshdesk", category: "商业财务", description: "汇总多渠道客户支持工单、自动分派与知识库回复" },
  { slug: "mailchimp", name: "Mailchimp", category: "商业财务", description: "管理邮件订阅受众分群、营销活动发送与打开率" },
  { slug: "sendgrid", name: "SendGrid", category: "商业财务", description: "批量投递通知邮件、管理模板变量与退信统计" },

  // AI & Search (AI 与检索) — 7
  { slug: "perplexityai", name: "Perplexity AI", category: "AI 与检索", description: "AI 联网深度搜索、实时引用问答与行业研究综述" },
  { slug: "firecrawl", name: "Firecrawl", category: "AI 与检索", description: "整站爬取与网页转 Markdown 结构化内容提取" },
  { slug: "tavily", name: "Tavily Search", category: "AI 与检索", description: "面向 AI 代理优化的实时联网检索与事实摘要" },
  { slug: "serpapi", name: "SerpApi", category: "AI 与检索", description: "抓取 Google / 学术 / 新闻搜索引擎结构化结果" },
  { slug: "mem0", name: "Mem0", category: "AI 与检索", description: "跨会话持久化 AI 记忆层、用户偏好检索与知识图谱" },
  { slug: "elevenlabs", name: "ElevenLabs", category: "AI 与检索", description: "超拟真 AI 语音合成、声音克隆与多语种配音生成" },
  { slug: "heygen", name: "HeyGen", category: "AI 与检索", description: "生成数字人口播视频、多语种视频翻译与营销短片" },

  // Data & Cloud (数据与云) — 10
  { slug: "supabase", name: "Supabase", category: "数据与云", description: "查询托管 Postgres 表数据、Auth 用户与边缘存储桶" },
  { slug: "neon", name: "Neon Postgres", category: "数据与云", description: "管理 Serverless PostgreSQL 分支数据库与弹性计算实例" },
  { slug: "snowflake", name: "Snowflake", category: "数据与云", description: "运行云端数据仓库 OLAP 查询、数据集市与BI聚合" },
  { slug: "googlebigquery", name: "Google BigQuery", category: "数据与云", description: "执行大规模无服务器 SQL 数据分析与事件日志透视" },
  { slug: "cloudflare", name: "Cloudflare", category: "数据与云", description: "管理 DNS 解析记录、Workers 边缘脚本、KV 与 R2 存储" },
  { slug: "mixpanel", name: "Mixpanel", category: "数据与云", description: "分析产品事件漏斗、用户留存队列与核心转化指标" },
  { slug: "amplitude", name: "Amplitude", category: "数据与云", description: "洞察用户行为路径、功能使用分布与增长实验数据" },
  { slug: "ahrefs", name: "Ahrefs", category: "数据与云", description: "分析域名外链权重、自然搜索关键词排名与竞品 SEO" },
  { slug: "semrush", name: "Semrush", category: "数据与云", description: "监测站点 SEO 健康度、广告投放情报与流量来源分析" },
  { slug: "exa", name: "Exa AI Search", category: "数据与云", description: "面向 AI 代理的语义网页检索、论文抓取与实时情报提取" },
] as const;

const SLUG_ALIASES: Record<string, string> = {
  x: "twitter",
  gcal: "googlecalendar",
  gsheets: "googlesheets",
  gdocs: "googledocs",
  gdrive: "googledrive",
  gslides: "googleslides",
  gmeet: "googlemeet",
  googleanalytics: "google_analytics",
  googlemaps: "google_maps",
  onedrive: "one_drive",
  teams: "microsoft_teams",
  microsoftteams: "microsoft_teams",
  bigquery: "googlebigquery",
  postgresql: "postgres",
};

const EXCLUDED_COMPOSIO_SLUGS = new Set(["feishu", "lark", "feishu_cn", "larksuite"]);

export function isExcludedComposioSlug(rawSlug: string): boolean {
  const clean = rawSlug.trim().toLowerCase();
  if (!clean) return false;
  return EXCLUDED_COMPOSIO_SLUGS.has(clean);
}

export function composioApiBase(): string {
  return (process.env.THREE_PACE_COMPOSIO_API ?? "https://backend.composio.dev/api/v3.1").replace(/\/$/, "");
}

export function composioToolkitsApiBase(): string {
  if (process.env.THREE_PACE_COMPOSIO_TOOLKITS_API?.trim()) {
    return process.env.THREE_PACE_COMPOSIO_TOOLKITS_API.trim().replace(/\/$/, "");
  }
  const customApi = process.env.THREE_PACE_COMPOSIO_API?.trim();
  if (customApi) {
    try {
      const parsed = new URL(customApi);
      return `${parsed.origin}/api/v3`;
    } catch {
      // fall through
    }
  }
  return "https://backend.composio.dev/api/v3";
}

export function canonicalizeToolkitSlug(rawSlug: string): string {
  const clean = rawSlug.trim().toLowerCase();
  return SLUG_ALIASES[clean] ?? clean;
}

export function maskComposioKey(raw?: string | null): string | null {
  const s = (raw ?? "").trim();
  if (!s) return null;
  if (s.length <= 6) return "••••••";
  const prefix = s.startsWith("ak_") ? "ak_" : s.slice(0, 3);
  return `${prefix}••••${s.slice(-4)}`;
}

function composioConfigPath(dataDir: string): string {
  return path.join(dataDir, "composio.json");
}

function defaultUserId(store: ThreePaceStore): string {
  const meId = store.getSnapshot().me.id?.trim();
  if (meId) return `3pace_${meId}`;
  return `3pace_${crypto.randomBytes(6).toString("hex")}`;
}

function sanitizeAccountSlots(raw: unknown): ComposioAccountSlot[] {
  if (!Array.isArray(raw)) return [];
  const out: ComposioAccountSlot[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const obj = item as Partial<ComposioAccountSlot>;
    const id = typeof obj.id === "string" ? obj.id.trim() : "";
    const appSlug = typeof obj.appSlug === "string" ? canonicalizeToolkitSlug(obj.appSlug) : "";
    const userId = typeof obj.userId === "string" ? obj.userId.trim() : "";
    if (!id || !appSlug || !userId || seen.has(id)) continue;
    seen.add(id);
    const label = typeof obj.label === "string" && obj.label.trim() ? obj.label.trim() : "默认账号";
    const status: ComposioAccountSlot["status"] =
      obj.status === "connected" || obj.status === "pending" || obj.status === "disconnected"
        ? obj.status
        : "pending";
    const connectedAccountId =
      typeof obj.connectedAccountId === "string" && obj.connectedAccountId.trim()
        ? obj.connectedAccountId.trim()
        : null;
    const connectedAt =
      typeof obj.connectedAt === "number" && Number.isFinite(obj.connectedAt) ? obj.connectedAt : null;
    out.push({
      id,
      appSlug,
      label,
      userId,
      connectedAccountId,
      status,
      connectedAt,
    });
  }
  return out;
}

export function loadComposioConfig(store: ThreePaceStore): ComposioPersistedConfig {
  const fallbackUserId = defaultUserId(store);
  try {
    const filePath = composioConfigPath(store.dataDir);
    if (!fs.existsSync(filePath)) {
      return { userId: fallbackUserId, accountSlots: [] };
    }
    const raw = fs.readFileSync(filePath, "utf8");
    const parsed = JSON.parse(raw) as Partial<ComposioPersistedConfig>;
    const savedUserId = typeof parsed.userId === "string" && parsed.userId.trim() ? parsed.userId.trim() : "";
    const savedSessionId =
      typeof parsed.sessionId === "string" && parsed.sessionId.trim() ? parsed.sessionId.trim() : undefined;
    const accountSlots = sanitizeAccountSlots(parsed.accountSlots);

    return {
      apiKey: typeof parsed.apiKey === "string" && parsed.apiKey.trim() ? parsed.apiKey.trim() : undefined,
      userId: savedUserId || fallbackUserId,
      sessionId: savedSessionId,
      mcpUrl: typeof parsed.mcpUrl === "string" && parsed.mcpUrl.trim() ? parsed.mcpUrl.trim() : undefined,
      accountSlots,
    };
  } catch {
    return { userId: fallbackUserId, accountSlots: [] };
  }
}

export function writeComposioConfig(dataDir: string, cfg: ComposioPersistedConfig): void {
  fs.mkdirSync(dataDir, { recursive: true });
  const filePath = composioConfigPath(dataDir);
  const sanitizedSlots = sanitizeAccountSlots(cfg.accountSlots);
  const payload: ComposioPersistedConfig = {
    ...(cfg.apiKey?.trim() ? { apiKey: cfg.apiKey.trim() } : {}),
    userId: cfg.userId,
    ...(cfg.sessionId?.trim() ? { sessionId: cfg.sessionId.trim() } : {}),
    ...(cfg.mcpUrl?.trim() ? { mcpUrl: cfg.mcpUrl.trim() } : {}),
    ...(sanitizedSlots.length > 0 ? { accountSlots: sanitizedSlots } : {}),
  };
  fs.writeFileSync(filePath, `${JSON.stringify(payload, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
  try {
    fs.chmodSync(filePath, 0o600);
  } catch {
    // Ignore on platforms without POSIX chmod
  }
}

function resolveEffectiveApiKey(cfg: ComposioPersistedConfig, dataDir?: string): string | undefined {
  const fromFile = cfg.apiKey?.trim();
  if (fromFile) return fromFile;
  if (dataDir) {
    const vaultMatch = loadVaultKeys(dataDir).find(
      (k) => k.name.trim().toUpperCase() === "COMPOSIO_API_KEY" && k.value.trim().length > 0,
    );
    if (vaultMatch) {
      const vaultKey = vaultMatch.value.trim();
      writeComposioConfig(dataDir, { ...cfg, apiKey: vaultKey });
      return vaultKey;
    }
  }
  const fromEnv = process.env.COMPOSIO_API_KEY?.trim();
  return fromEnv || undefined;
}

export function isAllowedComposioUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    const customApi = process.env.THREE_PACE_COMPOSIO_API?.trim();
    if (customApi) {
      try {
        const customOrigin = new URL(customApi).origin;
        if (parsed.origin === customOrigin) return true;
      } catch {
        // Fall through to standard composio.dev validation
      }
    }
    if (parsed.protocol !== "https:") return false;
    const host = parsed.hostname.toLowerCase();
    return host === "composio.dev" || host.endsWith(".composio.dev");
  } catch {
    return false;
  }
}

function buildDisconnectedCatalog(accountSlots: ComposioAccountSlot[] = []): ComposioAppStatus[] {
  const localSlotsBySlug = new Map<string, ComposioAccountSummary[]>();
  for (const slot of accountSlots) {
    if (!isLocalMacSlot(slot) || slot.status !== "connected") continue;
    const slug = canonicalizeToolkitSlug(slot.appSlug);
    const list = localSlotsBySlug.get(slug) ?? [];
    list.push({ ...slot, appSlug: slug, alias: slot.label });
    localSlotsBySlug.set(slug, list);
  }
  return CURATED_APPS.map((app) => {
    const localAccounts = localSlotsBySlug.get(app.slug) ?? [];
    const connected = localAccounts.length > 0;
    return {
      ...app,
      connected,
      pending: false,
      status: connected ? "ACTIVE" : "DISCONNECTED",
      accounts: localAccounts,
    };
  });
}

function syncComposioMcpInStore(store: ThreePaceStore, mcpUrl: string | null, forceEnable = false): void {
  const snap = store.getSnapshot();
  const existing = snap.mcpServers.find((m) => m.id === COMPOSIO_MCP_SERVER_ID);

  if (!mcpUrl) {
    if (!existing) return;
    store.mutate("composio_mcp_removed", (draft) => {
      draft.mcpServers = draft.mcpServers.filter((m) => m.id !== COMPOSIO_MCP_SERVER_ID);
    });
    return;
  }

  if (
    existing &&
    existing.commandOrUrl === mcpUrl &&
    existing.transport === "http" &&
    existing.name === COMPOSIO_MCP_SERVER_NAME &&
    (!forceEnable || existing.enabled)
  ) {
    return;
  }

  store.mutate("composio_mcp_synced", (draft) => {
    const found = draft.mcpServers.find((m) => m.id === COMPOSIO_MCP_SERVER_ID);
    if (found) {
      found.name = COMPOSIO_MCP_SERVER_NAME;
      found.transport = "http";
      found.commandOrUrl = mcpUrl;
      if (forceEnable) found.enabled = true;
    } else {
      const item: McpServerItem = {
        id: COMPOSIO_MCP_SERVER_ID,
        name: COMPOSIO_MCP_SERVER_NAME,
        transport: "http",
        commandOrUrl: mcpUrl,
        enabled: true,
        toolCount: CURATED_APPS.length,
      };
      draft.mcpServers.unshift(item);
    }
  });
}

class ComposioHttpError extends Error {
  public readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

async function composioFetchJson<T = Record<string, unknown>>(
  url: string,
  apiKey: string,
  init?: RequestInit,
): Promise<{ status: number; data: T }> {
  const res = await fetch(url, {
    ...init,
    signal: init?.signal ?? AbortSignal.timeout(15_000),
    headers: {
      Accept: "application/json",
      "x-api-key": apiKey,
      ...(init?.body ? { "Content-Type": "application/json" } : {}),
      ...(init?.headers ?? {}),
    },
  });

  const text = await res.text();
  let parsed: unknown = {};
  if (text.trim()) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = { raw: text.slice(0, 300) };
    }
  }

  if (!res.ok) {
    const errObj = parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {};
    const detail =
      typeof errObj.message === "string"
        ? errObj.message
        : typeof (errObj.error as Record<string, unknown> | undefined)?.message === "string"
          ? String((errObj.error as Record<string, unknown>).message)
          : typeof errObj.error === "string"
            ? errObj.error
            : `HTTP ${res.status}`;
    if (res.status === 401 || res.status === 403) {
      throw new ComposioHttpError(res.status, `Composio API Key 无效或无权限 (${detail})`);
    }
    throw new ComposioHttpError(res.status, `Composio 请求失败 (${detail})`);
  }

  return { status: res.status, data: parsed as T };
}

function extractSessionFields(data: Record<string, unknown>, fallbackSessionId?: string, fallbackMcpUrl?: string) {
  const sessionId = String(data.session_id ?? data.sessionId ?? data.id ?? fallbackSessionId ?? "").trim();
  const mcpObj = data.mcp && typeof data.mcp === "object" ? (data.mcp as Record<string, unknown>) : undefined;
  const mcpUrl = String(mcpObj?.url ?? data.mcp_url ?? data.mcpUrl ?? fallbackMcpUrl ?? "").trim();
  return { sessionId, mcpUrl };
}

export async function ensureComposioSession(
  store: ThreePaceStore,
  options?: { forceEnableMcp?: boolean },
): Promise<{ apiKey: string; userId: string; sessionId: string; mcpUrl: string }> {
  const cfg = loadComposioConfig(store);
  const apiKey = resolveEffectiveApiKey(cfg, store.dataDir);
  if (!apiKey) {
    throw new Error("尚未配置 Composio API Key");
  }

  const base = composioApiBase();
  let sessionId = cfg.sessionId;
  let mcpUrl = cfg.mcpUrl;

  if (sessionId) {
    try {
      const existing = await composioFetchJson<Record<string, unknown>>(
        `${base}/tool_router/session/${encodeURIComponent(sessionId)}`,
        apiKey,
      );
      const extracted = extractSessionFields(existing.data, sessionId, mcpUrl);
      if (extracted.sessionId && extracted.mcpUrl) {
        if (!isAllowedComposioUrl(extracted.mcpUrl)) {
          throw new Error(`Composio 返回了不受信任的 MCP 地址: ${extracted.mcpUrl}`);
        }
        sessionId = extracted.sessionId;
        mcpUrl = extracted.mcpUrl;
        if (sessionId !== cfg.sessionId || mcpUrl !== cfg.mcpUrl) {
          writeComposioConfig(store.dataDir, { ...cfg, sessionId, mcpUrl });
        }
        syncComposioMcpInStore(store, mcpUrl, Boolean(options?.forceEnableMcp));
        return { apiKey, userId: cfg.userId, sessionId, mcpUrl };
      }
    } catch (err) {
      if (
        err instanceof ComposioHttpError &&
        (err.status === 404 || err.status === 400 || err.status === 403 || err.status === 410 || err.status === 422)
      ) {
        sessionId = undefined;
        mcpUrl = undefined;
      } else {
        throw err;
      }
    }
  }

  const created = await composioFetchJson<Record<string, unknown>>(`${base}/tool_router/session`, apiKey, {
    method: "POST",
    body: JSON.stringify({
      user_id: cfg.userId,
      manage_connections: {
        enable: true,
        enable_wait_for_connections: true,
        enable_connection_removal: true,
      },
      multi_account: {
        enable: true,
        max_accounts_per_toolkit: 5,
        require_explicit_selection: true,
      },
    }),
  });

  const extracted = extractSessionFields(created.data);
  if (!extracted.sessionId) {
    throw new Error("Composio 未返回有效的 Tool Router session_id");
  }
  if (!extracted.mcpUrl || !isAllowedComposioUrl(extracted.mcpUrl)) {
    throw new Error("Composio 未返回受信任的 MCP URL");
  }

  writeComposioConfig(store.dataDir, {
    ...cfg,
    sessionId: extracted.sessionId,
    mcpUrl: extracted.mcpUrl,
  });
  syncComposioMcpInStore(store, extracted.mcpUrl, true);

  return {
    apiKey,
    userId: cfg.userId,
    sessionId: extracted.sessionId,
    mcpUrl: extracted.mcpUrl,
  };
}

function unwrapItems(payload: unknown): Array<Record<string, unknown>> {
  if (Array.isArray(payload)) return payload as Array<Record<string, unknown>>;
  if (payload && typeof payload === "object") {
    const obj = payload as Record<string, unknown>;
    if (Array.isArray(obj.items)) return obj.items as Array<Record<string, unknown>>;
    if (Array.isArray(obj.data)) return obj.data as Array<Record<string, unknown>>;
    if (Array.isArray(obj.toolkits)) return obj.toolkits as Array<Record<string, unknown>>;
  }
  return [];
}

function extractAccountSlug(acc: Record<string, unknown>): string {
  const tk = acc.toolkit;
  if (typeof tk === "string" && tk.trim()) return canonicalizeToolkitSlug(tk);
  if (tk && typeof tk === "object") {
    const tkObj = tk as Record<string, unknown>;
    const raw = String(tkObj.slug ?? tkObj.name ?? "").trim();
    if (raw) return canonicalizeToolkitSlug(raw);
  }
  const fallback = String(acc.toolkit_slug ?? acc.toolkitSlug ?? acc.appName ?? acc.appUniqueId ?? "").trim();
  return canonicalizeToolkitSlug(fallback);
}

function isActiveStatus(status: string): boolean {
  const upper = status.toUpperCase();
  return upper === "ACTIVE" || upper === "CONNECTED";
}

function isPendingStatus(status: string): boolean {
  const upper = status.toUpperCase();
  return upper === "INITIATED" || upper === "INITIALIZING" || upper === "PENDING";
}

function inferDynamicToolkitCategory(rawTk: Record<string, unknown>, slug: string): ComposioCategory {
  const metaObj = rawTk.meta && typeof rawTk.meta === "object" ? (rawTk.meta as Record<string, unknown>) : undefined;
  const rawCats = Array.isArray(rawTk.categories)
    ? rawTk.categories
    : Array.isArray(metaObj?.categories)
      ? (metaObj.categories as unknown[])
      : [];
  const catHint = `${slug} ${rawCats
    .map((c) => (typeof c === "string" ? c : c && typeof c === "object" ? String((c as { name?: unknown; slug?: unknown }).name ?? (c as { slug?: unknown }).slug ?? "") : ""))
    .join(" ")}`.toLowerCase();

  if (catHint.includes("google") || catHint.includes("youtube") || slug.startsWith("google")) return "谷歌套件";
  if (
    catHint.includes("ai") ||
    catHint.includes("llm") ||
    catHint.includes("crawl") ||
    catHint.includes("voice") ||
    catHint.includes("memory")
  ) {
    return "AI 与检索";
  }
  if (
    catHint.includes("database") ||
    catHint.includes("data") ||
    catHint.includes("cloud") ||
    catHint.includes("sql") ||
    catHint.includes("storage") ||
    catHint.includes("search")
  ) {
    return "数据与云";
  }
  if (
    catHint.includes("developer") ||
    catHint.includes("dev") ||
    catHint.includes("code") ||
    catHint.includes("git") ||
    catHint.includes("design") ||
    catHint.includes("devops") ||
    catHint.includes("monitoring")
  ) {
    return "研发设计";
  }
  if (
    catHint.includes("social") ||
    catHint.includes("messaging") ||
    catHint.includes("communication") ||
    catHint.includes("chat")
  ) {
    return "社交消息";
  }
  if (
    catHint.includes("crm") ||
    catHint.includes("finance") ||
    catHint.includes("payment") ||
    catHint.includes("sales") ||
    catHint.includes("ecommerce") ||
    catHint.includes("marketing")
  ) {
    return "商业财务";
  }
  return "办公协作";
}

function formatDynamicToolkitApp(rawTk: Record<string, unknown>, slug: string): CuratedComposioApp {
  const metaObj = rawTk.meta && typeof rawTk.meta === "object" ? (rawTk.meta as Record<string, unknown>) : undefined;
  const rawName = String(rawTk.name ?? metaObj?.name ?? slug).trim();
  const name = rawName || slug.charAt(0).toUpperCase() + slug.slice(1);
  const rawDesc = String(rawTk.description ?? metaObj?.description ?? "").trim();
  return {
    slug,
    name,
    category: inferDynamicToolkitCategory(rawTk, slug),
    description: rawDesc ? rawDesc.slice(0, 140) : `连接 ${name} 工具集并同步自动化动作`,
  };
}

function extractAccountUserId(acc: Record<string, unknown>): string {
  const candidates = [
    acc.user_id,
    acc.userId,
    acc.clientUniqueUserId,
    acc.client_unique_user_id,
    acc.entity_id,
    acc.entityId,
  ];
  for (const val of candidates) {
    if (typeof val === "string" && val.trim()) return val.trim();
  }
  return "";
}

function pickDominantActiveUserId(items: Array<Record<string, unknown>>): string | null {
  const counts = new Map<string, number>();
  for (const item of items) {
    const status = String(item.status ?? "UNKNOWN").toUpperCase();
    if (!isActiveStatus(status)) continue;
    const uid = extractAccountUserId(item);
    if (!uid) continue;
    counts.set(uid, (counts.get(uid) ?? 0) + 1);
  }
  let bestUid: string | null = null;
  let bestCount = 0;
  for (const [uid, cnt] of counts.entries()) {
    if (cnt > bestCount) {
      bestUid = uid;
      bestCount = cnt;
    }
  }
  return bestUid;
}

function parseAccountTimestamp(acc: Record<string, unknown>): number | null {
  const raw = acc.created_at ?? acc.createdAt ?? acc.updated_at ?? acc.updatedAt;
  if (typeof raw === "number" && Number.isFinite(raw)) return raw;
  if (typeof raw === "string" && raw.trim()) {
    const ms = Date.parse(raw);
    if (Number.isFinite(ms)) return ms;
  }
  return null;
}

function normalizeRemoteSlotStatus(rawStatus: string): ComposioAccountSlot["status"] {
  if (isActiveStatus(rawStatus)) return "connected";
  if (isPendingStatus(rawStatus)) return "pending";
  return "disconnected";
}

function reconcileAccountSlotsWithRemote(
  slots: ComposioAccountSlot[],
  accountItems: Array<Record<string, unknown>>,
): { slots: ComposioAccountSlot[]; changed: boolean } {
  if (slots.length === 0) return { slots: [], changed: false };
  let changed = false;
  const now = Date.now();
  const nextSlots = slots.map((slot) => {
    // Preserve local macOS Apple app slots (never reconciled against Composio Cloud)
    if (isLocalMacSlot(slot)) {
      return slot;
    }
    const slotSlug = canonicalizeToolkitSlug(slot.appSlug);
    const matchingAccounts = accountItems.filter((rawAcc) => {
      const accId = String(rawAcc.id ?? rawAcc.nanoid ?? "").trim();
      const accSlug = extractAccountSlug(rawAcc);
      const accUserId = extractAccountUserId(rawAcc) || String(rawAcc.__queriedUserId ?? "").trim();
      if (slot.connectedAccountId && accId && accId === slot.connectedAccountId) {
        return true;
      }
      return accSlug === slotSlug && Boolean(accUserId) && accUserId === slot.userId;
    });

    const match =
      matchingAccounts.find((a) => isActiveStatus(String(a.status ?? "UNKNOWN"))) ??
      matchingAccounts.find((a) => isPendingStatus(String(a.status ?? "UNKNOWN"))) ??
      matchingAccounts[0];

    if (match) {
      const matchId = String(match.id ?? match.nanoid ?? "").trim() || slot.connectedAccountId || null;
      const remoteStatus = normalizeRemoteSlotStatus(String(match.status ?? "UNKNOWN"));
      const nextConnectedAt =
        remoteStatus === "connected"
          ? (slot.connectedAt ?? parseAccountTimestamp(match) ?? now)
          : slot.connectedAt ?? null;
      if (
        slot.status !== remoteStatus ||
        slot.connectedAccountId !== matchId ||
        slot.connectedAt !== nextConnectedAt
      ) {
        changed = true;
      }
      return {
        ...slot,
        appSlug: slotSlug,
        connectedAccountId: matchId,
        status: remoteStatus,
        connectedAt: nextConnectedAt,
      };
    }

    if (slot.status === "connected") {
      changed = true;
      return { ...slot, status: "disconnected" as const };
    }
    return slot;
  });

  return { slots: nextSlots, changed };
}

function assembleComposioApps(
  toolkitItems: Array<Record<string, unknown>>,
  accountItems: Array<Record<string, unknown>>,
  dynamicCatalogItems: Array<Record<string, unknown>>,
  accountSlots: ComposioAccountSlot[] = [],
  fallbackUserId = "",
): ComposioAppStatus[] {
  const accountsBySlug = new Map<string, ComposioAccountSummary[]>();
  const remoteAccountMetaById = new Map<string, { alias?: string; userId?: string; connectedAt?: number | null }>();

  for (const rawAcc of accountItems) {
    const id = String(rawAcc.id ?? rawAcc.nanoid ?? "").trim();
    if (!id) continue;
    const aliasRaw = rawAcc.alias ?? rawAcc.label ?? rawAcc.word_id;
    const alias = typeof aliasRaw === "string" && aliasRaw.trim() ? aliasRaw.trim() : undefined;
    const userId = extractAccountUserId(rawAcc) || String(rawAcc.__queriedUserId ?? "").trim() || fallbackUserId;
    remoteAccountMetaById.set(id, { alias, userId, connectedAt: parseAccountTimestamp(rawAcc) });
  }

  const coveredAccountIds = new Set<string>();
  const coveredSlotUserSlugKeys = new Set<string>();

  // 1. Seed visible accounts from persisted accountSlots (connected + pending)
  for (const slot of accountSlots) {
    const slug = canonicalizeToolkitSlug(slot.appSlug);
    if (!slug || isExcludedComposioSlug(slug) || slot.status === "disconnected") continue;
    const remoteMeta = slot.connectedAccountId ? remoteAccountMetaById.get(slot.connectedAccountId) : undefined;
    const list = accountsBySlug.get(slug) ?? [];
    if (!list.some((existing) => existing.id === slot.id)) {
      list.push({
        id: slot.id,
        appSlug: slug,
        label: slot.label,
        ...(remoteMeta?.alias ? { alias: remoteMeta.alias } : { alias: slot.label }),
        userId: slot.userId,
        connectedAccountId: slot.connectedAccountId ?? null,
        status: slot.status,
        connectedAt: slot.connectedAt ?? remoteMeta?.connectedAt ?? null,
      });
      accountsBySlug.set(slug, list);
    }
    if (slot.connectedAccountId) coveredAccountIds.add(slot.connectedAccountId);
    coveredAccountIds.add(slot.id);
    coveredSlotUserSlugKeys.add(`${slug}::${slot.userId}`);
  }

  // 2. Append any remote connected_accounts not already backed by a persisted slot
  for (const rawAcc of accountItems) {
    const slug = extractAccountSlug(rawAcc);
    const id = String(rawAcc.id ?? rawAcc.nanoid ?? "").trim();
    if (!slug || !id || isExcludedComposioSlug(slug)) continue;
    const rawStatus = String(rawAcc.status ?? "UNKNOWN").toUpperCase();
    const slotStatus = normalizeRemoteSlotStatus(rawStatus);
    if (slotStatus === "disconnected") continue;
    const accUserId = extractAccountUserId(rawAcc) || String(rawAcc.__queriedUserId ?? "").trim() || fallbackUserId;
    if (coveredAccountIds.has(id)) continue;
    if (accUserId && coveredSlotUserSlugKeys.has(`${slug}::${accUserId}`)) {
      // Already represented by a persisted slot for this (slug, userId)
      continue;
    }
    const aliasRaw = rawAcc.alias ?? rawAcc.label ?? rawAcc.word_id;
    const alias = typeof aliasRaw === "string" && aliasRaw.trim() ? aliasRaw.trim() : undefined;
    const list = accountsBySlug.get(slug) ?? [];
    if (!list.some((existing) => existing.id === id || existing.connectedAccountId === id)) {
      list.push({
        id,
        appSlug: slug,
        label: alias || (list.length === 0 ? "默认账号" : `账号 ${list.length + 1}`),
        ...(alias ? { alias } : {}),
        userId: accUserId,
        connectedAccountId: id,
        status: slotStatus,
        connectedAt: slotStatus === "connected" ? (parseAccountTimestamp(rawAcc) ?? null) : null,
      });
      accountsBySlug.set(slug, list);
    }
    coveredAccountIds.add(id);
  }

  const toolkitStateBySlug = new Map<string, { active: boolean; pending: boolean; status: string }>();
  for (const rawTk of toolkitItems) {
    const rawSlug = String(rawTk.slug ?? rawTk.toolkit ?? rawTk.name ?? "").trim();
    if (!rawSlug) continue;
    const slug = canonicalizeToolkitSlug(rawSlug);
    if (isExcludedComposioSlug(rawSlug) || isExcludedComposioSlug(slug)) continue;
    const connObj = rawTk.connection && typeof rawTk.connection === "object" ? (rawTk.connection as Record<string, unknown>) : undefined;
    const connAcc =
      (rawTk.connected_account && typeof rawTk.connected_account === "object"
        ? (rawTk.connected_account as Record<string, unknown>)
        : undefined) ??
      (connObj?.connected_account && typeof connObj.connected_account === "object"
        ? (connObj.connected_account as Record<string, unknown>)
        : undefined);

    if (connAcc) {
      const accId = String(connAcc.id ?? "").trim();
      const accStatusRaw = String(connAcc.status ?? "ACTIVE").toUpperCase();
      const accSlotStatus = normalizeRemoteSlotStatus(accStatusRaw);
      if (accId && accSlotStatus !== "disconnected" && !coveredAccountIds.has(accId)) {
        const list = accountsBySlug.get(slug) ?? [];
        if (!list.some((existing) => existing.id === accId || existing.connectedAccountId === accId)) {
          list.push({
            id: accId,
            appSlug: slug,
            label: list.length === 0 ? "默认账号" : `账号 ${list.length + 1}`,
            userId: fallbackUserId,
            connectedAccountId: accId,
            status: accSlotStatus,
            connectedAt: accSlotStatus === "connected" ? (parseAccountTimestamp(connAcc) ?? null) : null,
          });
          accountsBySlug.set(slug, list);
          coveredAccountIds.add(accId);
        }
      }
    }

    const rawStatus = String(connAcc?.status ?? rawTk.status ?? "").toUpperCase();
    const active =
      Boolean(rawTk.connected) ||
      Boolean(rawTk.is_active) ||
      Boolean(connObj?.is_active) ||
      isActiveStatus(rawStatus);
    const pending = !active && isPendingStatus(rawStatus);
    toolkitStateBySlug.set(slug, {
      active,
      pending,
      status: rawStatus || (active ? "ACTIVE" : "DISCONNECTED"),
    });
  }

  const mergedSeeds: CuratedComposioApp[] = CURATED_APPS.filter((a) => !isExcludedComposioSlug(a.slug));
  const seenSlugs = new Set<string>(mergedSeeds.map((a) => a.slug));
  for (const rawTk of dynamicCatalogItems) {
    const rawSlug = String(rawTk.slug ?? rawTk.toolkit ?? "").trim();
    if (!rawSlug) continue;
    const slug = canonicalizeToolkitSlug(rawSlug);
    if (!slug || isExcludedComposioSlug(rawSlug) || isExcludedComposioSlug(slug) || !/^[a-z0-9_-]+$/.test(slug) || seenSlugs.has(slug)) continue;
    seenSlugs.add(slug);
    mergedSeeds.push(formatDynamicToolkitApp(rawTk, slug));
  }

  return mergedSeeds.map((app) => {
    const accounts = accountsBySlug.get(app.slug) ?? [];
    const tkState = toolkitStateBySlug.get(app.slug);
    const hasActive = accounts.some((a) => a.status === "connected") || Boolean(tkState?.active);
    const hasPending = !hasActive && (accounts.some((a) => a.status === "pending") || Boolean(tkState?.pending));
    const status = hasActive
      ? "ACTIVE"
      : hasPending
        ? "INITIATED"
        : tkState?.status || "DISCONNECTED";

    return {
      ...app,
      connected: hasActive,
      pending: hasPending,
      status,
      accounts,
    };
  });
}

async function fetchSessionToolkitsPaginated(
  base: string,
  sessionId: string,
  apiKey: string,
  maxPages = 5,
): Promise<Array<Record<string, unknown>>> {
  const collected: Array<Record<string, unknown>> = [];
  const seenCursors = new Set<string>();
  let cursor: string | null = null;
  const endpoint = `${base}/tool_router/session/${encodeURIComponent(sessionId)}/toolkits`;

  for (let page = 0; page < maxPages; page += 1) {
    const query: string = cursor ? `?limit=20&cursor=${encodeURIComponent(cursor)}` : "?limit=20";
    const res = await composioFetchJson<unknown>(`${endpoint}${query}`, apiKey);
    collected.push(...unwrapItems(res.data));

    const payload: Record<string, unknown> | null =
      res.data && typeof res.data === "object" ? (res.data as Record<string, unknown>) : null;
    const rawNext: unknown = payload?.next_cursor ?? payload?.nextCursor;
    const nextCursor: string | null = typeof rawNext === "string" && rawNext.trim() ? rawNext.trim() : null;
    if (!nextCursor || seenCursors.has(nextCursor)) {
      break;
    }
    seenCursors.add(nextCursor);
    cursor = nextCursor;
  }

  return collected;
}

export async function getComposioStatus(store: ThreePaceStore): Promise<ComposioStatusPayload> {
  const cfg = loadComposioConfig(store);
  const apiKey = resolveEffectiveApiKey(cfg, store.dataDir);

  if (!apiKey) {
    return {
      ok: true,
      configured: false,
      keyHint: null,
      mcpUrl: null,
      apps: buildDisconnectedCatalog(cfg.accountSlots ?? []),
    };
  }

  const keyHint = maskComposioKey(apiKey);
  const base = composioApiBase();
  const v3Base = composioToolkitsApiBase();

  try {
    let session: { apiKey: string; userId: string; sessionId: string; mcpUrl: string } | null = null;
    try {
      session = await ensureComposioSession(store);
    } catch (sessionErr) {
      // If API key itself is invalid (401), do not mask the auth error unless v3 connected_accounts succeeds
      const [v3AccountsRes, v3ToolkitsRes] = await Promise.all([
        composioFetchJson<unknown>(`${v3Base}/connected_accounts?limit=100`, apiKey).catch(() => null),
        composioFetchJson<unknown>(`${v3Base}/toolkits?limit=50`, apiKey).catch(() => null),
      ]);
      if (!v3AccountsRes) {
        throw sessionErr;
      }
      const fallbackAccounts = unwrapItems(v3AccountsRes.data);
      const adoptedUserId = pickDominantActiveUserId(fallbackAccounts);
      const reconciledFallback = reconcileAccountSlotsWithRemote(cfg.accountSlots ?? [], fallbackAccounts);
      if ((adoptedUserId && adoptedUserId !== cfg.userId) || reconciledFallback.changed) {
        writeComposioConfig(store.dataDir, {
          ...cfg,
          apiKey,
          userId: adoptedUserId || cfg.userId,
          sessionId: adoptedUserId && adoptedUserId !== cfg.userId ? undefined : cfg.sessionId,
          accountSlots: reconciledFallback.slots,
        });
      }
      const dynamicCatalogItems = v3ToolkitsRes ? unwrapItems(v3ToolkitsRes.data) : [];
      const apps = assembleComposioApps(
        [],
        fallbackAccounts,
        dynamicCatalogItems,
        reconciledFallback.slots,
        adoptedUserId || cfg.userId,
      );
      recordEmailConnectedCache(store.dataDir, apps);
      return {
        ok: true,
        configured: true,
        keyHint,
        mcpUrl: cfg.mcpUrl ?? null,
        apps,
      };
    }

    const latestCfg = loadComposioConfig(store);
    const persistedSlots = latestCfg.accountSlots ?? [];
    const allUserIds = Array.from(
      new Set([
        session.userId,
        ...persistedSlots
          .filter((s) => !isLocalMacSlot(s))
          .map((s) => s.userId)
          .filter(Boolean),
      ]),
    );

    const [toolkitItemsRes, perUserAccountsRes, catalogToolkitsRes] = await Promise.all([
      fetchSessionToolkitsPaginated(base, session.sessionId, session.apiKey, 5).catch(() => null),
      Promise.all(
        allUserIds.map((uid) =>
          composioFetchJson<unknown>(
            `${base}/connected_accounts?user_ids=${encodeURIComponent(uid)}&limit=100`,
            session.apiKey,
          )
            .then((res) => ({ uid, ok: true as const, items: unwrapItems(res.data) }))
            .catch((err) => ({ uid, ok: false as const, err, items: [] as Array<Record<string, unknown>> })),
        ),
      ),
      composioFetchJson<unknown>(`${v3Base}/toolkits?limit=50`, session.apiKey).catch(() => null),
    ]);

    const primaryFetch = perUserAccountsRes[0];
    if (primaryFetch && !primaryFetch.ok && allUserIds.length === 1) {
      throw primaryFetch.err;
    }

    const toolkitItems = toolkitItemsRes ?? [];
    const mergedAccountItems: Array<Record<string, unknown>> = [];
    const seenAccountIds = new Set<string>();
    for (const batch of perUserAccountsRes) {
      for (const rawItem of batch.items) {
        const itemId = String(rawItem.id ?? rawItem.nanoid ?? "").trim();
        if (itemId && seenAccountIds.has(itemId)) continue;
        if (itemId) seenAccountIds.add(itemId);
        mergedAccountItems.push(
          extractAccountUserId(rawItem) ? rawItem : { ...rawItem, __queriedUserId: batch.uid },
        );
      }
    }

    let accountItems = mergedAccountItems;
    const dynamicCatalogItems = catalogToolkitsRes ? unwrapItems(catalogToolkitsRes.data) : [];
    let effectiveMcpUrl: string | null = session.mcpUrl;
    let effectiveUserId = session.userId;

    if (accountItems.length === 0) {
      const projectWideRes =
        (await composioFetchJson<unknown>(`${v3Base}/connected_accounts?limit=100`, session.apiKey).catch(() => null)) ??
        (await composioFetchJson<unknown>(`${base}/connected_accounts?limit=100`, session.apiKey).catch(() => null));
      if (projectWideRes) {
        const projectItems = unwrapItems(projectWideRes.data);
        const activeOrPending = projectItems.filter((item) => {
          const st = String(item.status ?? "").toUpperCase();
          return isActiveStatus(st) || isPendingStatus(st);
        });
        if (activeOrPending.length > 0) {
          accountItems = activeOrPending;
          const adoptedUserId = pickDominantActiveUserId(activeOrPending);
          if (adoptedUserId && adoptedUserId !== session.userId) {
            effectiveUserId = adoptedUserId;
            writeComposioConfig(store.dataDir, {
              ...latestCfg,
              apiKey: session.apiKey,
              userId: adoptedUserId,
              sessionId: undefined,
              mcpUrl: undefined,
              accountSlots: persistedSlots,
            });
            try {
              const refreshedSession = await ensureComposioSession(store, { forceEnableMcp: true });
              effectiveMcpUrl = refreshedSession.mcpUrl;
            } catch {
              // Keep existing MCP URL if session recreation fails
            }
          }
        }
      }
    }

    const reconciled = reconcileAccountSlotsWithRemote(persistedSlots, accountItems);
    if (reconciled.changed) {
      const currentAfter = loadComposioConfig(store);
      writeComposioConfig(store.dataDir, {
        ...currentAfter,
        accountSlots: reconciled.slots,
      });
    }

    const apps = assembleComposioApps(
      toolkitItems,
      accountItems,
      dynamicCatalogItems,
      reconciled.slots,
      effectiveUserId,
    );
    recordEmailConnectedCache(store.dataDir, apps);

    return {
      ok: true,
      configured: true,
      keyHint,
      mcpUrl: effectiveMcpUrl,
      apps,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const offline = !(err instanceof ComposioHttpError);
    return {
      ok: true,
      configured: true,
      keyHint,
      mcpUrl: cfg.mcpUrl ?? null,
      apps: buildDisconnectedCatalog(cfg.accountSlots ?? []),
      error: offline ? `暂时无法连接 Composio 服务：${message}` : message,
      offline,
    };
  }
}

const COMPOSIO_EMAIL_SLUGS = new Set(["gmail", "outlook"]);
const EMAIL_CONNECTED_CACHE_TTL_MS = 5 * 60_000;
const emailConnectedCacheByDataDir = new Map<string, { connected: boolean; checkedAt: number }>();

function recordEmailConnectedCache(dataDir: string, apps: ComposioAppStatus[]): void {
  const connected = apps.some((a) => COMPOSIO_EMAIL_SLUGS.has(a.slug) && a.connected);
  emailConnectedCacheByDataDir.set(dataDir, { connected, checkedAt: Date.now() });
}

export function clearComposioEmailConnectedCache(dataDir?: string): void {
  if (dataDir) {
    emailConnectedCacheByDataDir.delete(dataDir);
  } else {
    emailConnectedCacheByDataDir.clear();
  }
}

export function hasConnectedComposioEmailSync(store: ThreePaceStore): boolean {
  const cfg = loadComposioConfig(store);
  const hasConnectedSlot = (cfg.accountSlots ?? []).some(
    (slot) => COMPOSIO_EMAIL_SLUGS.has(canonicalizeToolkitSlug(slot.appSlug)) && slot.status === "connected",
  );
  if (hasConnectedSlot) return true;
  const cached = emailConnectedCacheByDataDir.get(store.dataDir);
  if (cached) return cached.connected;
  return false;
}

export async function resolveComposioEmailConnected(
  store: ThreePaceStore,
  timeoutMs = 1500,
): Promise<boolean> {
  const cfg = loadComposioConfig(store);
  const hasConnectedSlot = (cfg.accountSlots ?? []).some(
    (slot) => COMPOSIO_EMAIL_SLUGS.has(canonicalizeToolkitSlug(slot.appSlug)) && slot.status === "connected",
  );
  if (hasConnectedSlot) {
    emailConnectedCacheByDataDir.set(store.dataDir, { connected: true, checkedAt: Date.now() });
    return true;
  }
  const cached = emailConnectedCacheByDataDir.get(store.dataDir);
  if (cached && Date.now() - cached.checkedAt < EMAIL_CONNECTED_CACHE_TTL_MS) {
    return cached.connected;
  }
  const apiKey = resolveEffectiveApiKey(cfg, store.dataDir);
  if (!apiKey) {
    emailConnectedCacheByDataDir.set(store.dataDir, { connected: false, checkedAt: Date.now() });
    return false;
  }
  const status = await Promise.race([
    getComposioStatus(store).catch(() => null),
    new Promise<null>((resolve) => {
      const t = setTimeout(() => resolve(null), Math.max(100, timeoutMs));
      t.unref?.();
    }),
  ]);
  if (!status?.configured) return cached?.connected ?? false;
  return status.apps.some((a) => COMPOSIO_EMAIL_SLUGS.has(a.slug) && a.connected);
}

export async function saveComposioConfig(
  store: ThreePaceStore,
  input: { apiKey?: string; clear?: boolean; [key: string]: unknown },
): Promise<(ComposioStatusPayload & { ok: true }) | { ok: false; error: string }> {
  const current = loadComposioConfig(store);

  if (input.clear) {
    writeComposioConfig(store.dataDir, { userId: current.userId });
    syncComposioMcpInStore(store, null);
    return getComposioStatus(store);
  }

  const nextKey = typeof input.apiKey === "string" ? input.apiKey.trim() : "";

  if (!nextKey) {
    return { ok: false, error: "请输入有效的 Composio API Key" };
  }

  const keyChanged = current.apiKey !== nextKey;
  writeComposioConfig(store.dataDir, {
    apiKey: nextKey,
    userId: current.userId,
    sessionId: keyChanged ? undefined : current.sessionId,
    mcpUrl: keyChanged ? undefined : current.mcpUrl,
    accountSlots: keyChanged ? [] : current.accountSlots,
  });

  try {
    await ensureComposioSession(store, { forceEnableMcp: true });
  } catch {
    // getComposioStatus below surfaces session/network errors or falls back cleanly to v3 connected_accounts
  }

  return getComposioStatus(store);
}

export async function connectComposioApp(
  store: ThreePaceStore,
  input: {
    appSlug: string;
    label?: string;
    createNewAccount?: boolean;
  },
): Promise<{
  ok: true;
  slug: string;
  appSlug: string;
  redirectUrl: string;
  connectedAccountId?: string;
  local?: boolean;
  message?: string;
  slot: ComposioAccountSlot;
}> {
  const canonicalSlug = canonicalizeToolkitSlug(input.appSlug);
  if (!canonicalSlug || !/^[a-z0-9_-]+$/.test(canonicalSlug)) {
    throw new Error("无效的应用标识 (slug)");
  }
  if (isExcludedComposioSlug(input.appSlug) || isExcludedComposioSlug(canonicalSlug)) {
    throw new Error("飞书与 Lark 已独立为原生 lark-cli IM 渠道插件，请在「工作台 → IM 渠道插件」中直接安装并连接。");
  }

  // Handle local macOS Apple apps (Mail, Calendar, Notes, Reminders) natively via AppleScript
  // instead of sending them to Composio Cloud OAuth (which always fails).
  const localSpec = LOCAL_MAC_APPLE_APPS[canonicalSlug];
  if (localSpec) {
    if (process.platform !== "darwin") {
      throw new Error(`${localSpec.displayName} 仅支持在 macOS 本机连接`);
    }

    let countLabel = "";
    if (process.env.THREE_PACE_TEST_MODE !== "1" || process.env.THREE_PACE_APPLE_PROBE_TEST === "1") {
      try {
        const osascriptBin = fs.existsSync("/usr/bin/osascript") ? "/usr/bin/osascript" : "osascript";
        const { stdout } = await execFileAsync(osascriptBin, ["-e", localSpec.probeScript], {
          timeout: 8_000,
          encoding: "utf8",
        });
        const count = Number.parseInt(stdout.trim(), 10);
        if (Number.isFinite(count) && count >= 0) {
          countLabel = `（已检测到 ${count} ${localSpec.unit}）`;
        }
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : String(err);
        const isAutomationDenied =
          /-1743|not authorized|not permitted|permission|assistive|automation/i.test(errMsg);
        if (isAutomationDenied) {
          throw new Error(
            `无法访问 ${localSpec.displayName}：缺少 macOS「自动化」控制权限。请在「系统设置 → 隐私与安全性 → 自动化」中允许 3pace 控制 ${localSpec.appName} 后重试。`,
          );
        }
        throw new Error(
          `连接本机 ${localSpec.displayName} 失败（请确认已打开 ${localSpec.appName} 并授予 macOS 自动化权限）：${errMsg.slice(0, 180)}`,
        );
      }
    }

    const cfg = loadComposioConfig(store);
    const existingSlots = [...(cfg.accountSlots ?? [])];
    const trimmedLabel = typeof input.label === "string" && input.label.trim() ? input.label.trim() : "";
    const now = Date.now();
    const existingIdx = existingSlots.findIndex(
      (s) => canonicalizeToolkitSlug(s.appSlug) === canonicalSlug && isLocalMacSlot(s),
    );
    const slotId = existingIdx >= 0 ? existingSlots[existingIdx]!.id : `local_${canonicalSlug}`;
    const localSlot: ComposioAccountSlot = {
      id: slotId,
      appSlug: canonicalSlug,
      label: trimmedLabel || `本机 ${localSpec.appName}`,
      userId: LOCAL_MAC_USER_ID,
      connectedAccountId: slotId,
      status: "connected",
      connectedAt: now,
    };

    if (existingIdx >= 0) {
      existingSlots[existingIdx] = localSlot;
    } else {
      existingSlots.push(localSlot);
    }
    writeComposioConfig(store.dataDir, { ...cfg, accountSlots: existingSlots });

    return {
      ok: true,
      slug: canonicalSlug,
      appSlug: canonicalSlug,
      redirectUrl: "",
      connectedAccountId: slotId,
      local: true,
      message: `已通过 macOS 原生自动化桥接连接本机 ${localSpec.displayName}${countLabel}`,
      slot: localSlot,
    };
  }

  const session = await ensureComposioSession(store);
  const cfg = loadComposioConfig(store);
  const existingSlots = cfg.accountSlots ?? [];
  const base = composioApiBase();

  const existingSlotsForApp = existingSlots.filter(
    (s) => canonicalizeToolkitSlug(s.appSlug) === canonicalSlug && s.status !== "disconnected",
  );

  // Detect whether this app already has a connected account on the base userId
  const coveredRemoteIds = new Set<string>(
    existingSlotsForApp.map((s) => s.connectedAccountId).filter((x): x is string => Boolean(x)),
  );
  const coveredBaseSlot = existingSlotsForApp.some((s) => s.userId === session.userId);
  let extraRemoteCountForSlug = 0;
  if (input.createNewAccount !== false) {
    const remoteRes = await composioFetchJson<unknown>(
      `${base}/connected_accounts?user_ids=${encodeURIComponent(session.userId)}&limit=100`,
      session.apiKey,
    ).catch(() => null);
    if (remoteRes) {
      const items = unwrapItems(remoteRes.data);
      const uniqueIds = new Set<string>();
      for (const acc of items) {
        if (extractAccountSlug(acc) !== canonicalSlug) continue;
        const st = String(acc.status ?? "UNKNOWN").toUpperCase();
        if (!isActiveStatus(st) && !isPendingStatus(st)) continue;
        const id = String(acc.id ?? acc.nanoid ?? "").trim();
        if (!id || coveredRemoteIds.has(id)) continue;
        const accUid = extractAccountUserId(acc);
        if (coveredBaseSlot && (!accUid || accUid === session.userId)) continue;
        uniqueIds.add(id);
      }
      extraRemoteCountForSlug = uniqueIds.size;
    }
  }

  const existingAccountCount = existingSlotsForApp.length + extraRemoteCountForSlug;
  const shouldUseScopedSlot =
    input.createNewAccount === true || (input.createNewAccount !== false && existingAccountCount > 0);

  const slotId = makeId("cacc");
  const trimmedLabel = typeof input.label === "string" && input.label.trim() ? input.label.trim() : "";

  let targetSessionId = session.sessionId;
  let targetUserId = session.userId;
  let effectiveLabel = trimmedLabel || (shouldUseScopedSlot ? `账号 ${existingAccountCount + 1}` : "默认账号");

  if (shouldUseScopedSlot) {
    targetUserId = `${session.userId}__${slotId}`;
    const slotSessionRes = await composioFetchJson<Record<string, unknown>>(`${base}/tool_router/session`, session.apiKey, {
      method: "POST",
      body: JSON.stringify({
        user_id: targetUserId,
        manage_connections: {
          enable: true,
          enable_wait_for_connections: true,
          enable_connection_removal: true,
        },
        multi_account: {
          enable: true,
          max_accounts_per_toolkit: 5,
          require_explicit_selection: true,
        },
      }),
    });
    const extracted = extractSessionFields(slotSessionRes.data);
    if (!extracted.sessionId) {
      throw new Error("Composio 未返回有效的多账号 session_id");
    }
    targetSessionId = extracted.sessionId;
  }

  const body: Record<string, unknown> = { toolkit: canonicalSlug };
  if (trimmedLabel) {
    body.alias = trimmedLabel;
  } else if (shouldUseScopedSlot) {
    body.alias = effectiveLabel;
  }

  const linked = await composioFetchJson<Record<string, unknown>>(
    `${base}/tool_router/session/${encodeURIComponent(targetSessionId)}/link`,
    session.apiKey,
    {
      method: "POST",
      body: JSON.stringify(body),
    },
  );

  const redirectUrl = String(linked.data.redirect_url ?? linked.data.redirectUrl ?? "").trim();
  if (!redirectUrl || !isAllowedComposioUrl(redirectUrl)) {
    throw new Error("Composio 未返回受信任的浏览器授权链接 (redirect_url)");
  }

  const connectedAccountIdRaw = linked.data.connected_account_id ?? linked.data.connectedAccountId ?? linked.data.id;
  const connectedAccountId =
    typeof connectedAccountIdRaw === "string" && connectedAccountIdRaw.trim()
      ? connectedAccountIdRaw.trim()
      : undefined;

  const newSlot: ComposioAccountSlot = {
    id: slotId,
    appSlug: canonicalSlug,
    label: effectiveLabel,
    userId: targetUserId,
    connectedAccountId: connectedAccountId ?? null,
    status: "pending",
    connectedAt: null,
  };

  const nextSlots = [...existingSlots, newSlot];
  writeComposioConfig(store.dataDir, {
    ...cfg,
    accountSlots: nextSlots,
  });

  return {
    ok: true,
    slug: canonicalSlug,
    appSlug: canonicalSlug,
    redirectUrl,
    ...(connectedAccountId ? { connectedAccountId } : {}),
    slot: newSlot,
  };
}

export async function authorizeComposioApp(
  store: ThreePaceStore,
  slug: string,
  alias?: string,
  options?: { createNewAccount?: boolean },
): Promise<{
  ok: true;
  slug: string;
  appSlug: string;
  redirectUrl: string;
  connectedAccountId?: string;
  local?: boolean;
  message?: string;
  slot: ComposioAccountSlot;
}> {
  return connectComposioApp(store, {
    appSlug: slug,
    label: alias,
    createNewAccount: options?.createNewAccount,
  });
}

export async function updateComposioAccountSlotLabel(
  store: ThreePaceStore,
  slotId: string,
  label: string,
  fallbackAppSlug?: string,
): Promise<{ ok: true; slot: ComposioAccountSlot }> {
  const cleanId = slotId.trim();
  const cleanLabel = label.trim();
  if (!cleanId) {
    throw new Error("缺少账号槽位 ID");
  }
  if (!cleanLabel) {
    throw new Error("账号标签不能为空");
  }

  const cfg = loadComposioConfig(store);
  const slots = [...(cfg.accountSlots ?? [])];
  const idx = slots.findIndex((s) => s.id === cleanId || s.connectedAccountId === cleanId);
  if (idx >= 0) {
    const updated: ComposioAccountSlot = { ...slots[idx]!, label: cleanLabel };
    slots[idx] = updated;
    writeComposioConfig(store.dataDir, { ...cfg, accountSlots: slots });
    return { ok: true, slot: updated };
  }

  // Allow labeling an existing remote connected account that wasn't materialized as a slot yet
  const apiKey = resolveEffectiveApiKey(cfg, store.dataDir);
  if (apiKey) {
    const base = composioApiBase();
    const v3Base = composioToolkitsApiBase();
    const remoteRes =
      (await composioFetchJson<unknown>(
        `${base}/connected_accounts?user_ids=${encodeURIComponent(cfg.userId)}&limit=100`,
        apiKey,
      ).catch(() => null)) ??
      (await composioFetchJson<unknown>(`${v3Base}/connected_accounts?limit=100`, apiKey).catch(() => null));
    const items = remoteRes ? unwrapItems(remoteRes.data) : [];
    const matched = items.find((acc) => String(acc.id ?? acc.nanoid ?? "").trim() === cleanId);
    if (matched) {
      const slug = extractAccountSlug(matched) || (fallbackAppSlug ? canonicalizeToolkitSlug(fallbackAppSlug) : "");
      if (slug) {
        const remoteStatus = normalizeRemoteSlotStatus(String(matched.status ?? "ACTIVE"));
        const materialized: ComposioAccountSlot = {
          id: cleanId,
          appSlug: slug,
          label: cleanLabel,
          userId: extractAccountUserId(matched) || cfg.userId,
          connectedAccountId: cleanId,
          status: remoteStatus,
          connectedAt: remoteStatus === "connected" ? (parseAccountTimestamp(matched) ?? Date.now()) : null,
        };
        slots.push(materialized);
        writeComposioConfig(store.dataDir, { ...cfg, accountSlots: slots });
        return { ok: true, slot: materialized };
      }
    }
  }

  const err = new Error(`Account slot not found: ${cleanId}`) as Error & { status?: number };
  err.status = 404;
  throw err;
}

export async function deleteComposioAccountSlot(
  store: ThreePaceStore,
  slotId: string,
): Promise<{ ok: true; slotId: string; appSlug?: string; disconnectedIds: string[] }> {
  const cleanId = slotId.trim();
  if (!cleanId) {
    throw new Error("缺少账号槽位 ID");
  }

  const cfg = loadComposioConfig(store);
  const apiKey = resolveEffectiveApiKey(cfg, store.dataDir);
  const slots = [...(cfg.accountSlots ?? [])];
  const idx = slots.findIndex((s) => s.id === cleanId || s.connectedAccountId === cleanId);
  const slot = idx >= 0 ? slots[idx] : undefined;

  // Handle local macOS Apple app slots locally without calling Composio Cloud
  if (slot && isLocalMacSlot(slot)) {
    slots.splice(idx, 1);
    writeComposioConfig(store.dataDir, { ...cfg, accountSlots: slots });
    return {
      ok: true,
      slotId: cleanId,
      appSlug: slot.appSlug,
      disconnectedIds: [slot.id],
    };
  }

  const targetRemoteIds = new Set<string>();
  if (slot?.connectedAccountId) {
    targetRemoteIds.add(slot.connectedAccountId);
  } else if (!slot) {
    targetRemoteIds.add(cleanId);
  }

  const base = composioApiBase();
  if (apiKey && slot) {
    const remoteRes = await composioFetchJson<unknown>(
      `${base}/connected_accounts?user_ids=${encodeURIComponent(slot.userId)}&limit=100`,
      apiKey,
    ).catch(() => null);
    if (remoteRes) {
      for (const acc of unwrapItems(remoteRes.data)) {
        const accId = String(acc.id ?? acc.nanoid ?? "").trim();
        const accSlug = extractAccountSlug(acc);
        if (accId && accSlug === canonicalizeToolkitSlug(slot.appSlug)) {
          const accUid = extractAccountUserId(acc);
          if (!accUid || accUid === slot.userId) {
            targetRemoteIds.add(accId);
          }
        }
      }
    }
  }

  const disconnectedIds: string[] = [];
  if (apiKey) {
    for (const remoteId of targetRemoteIds) {
      try {
        await composioFetchJson<unknown>(
          `${base}/connected_accounts/${encodeURIComponent(remoteId)}?revoke_on_delete=true`,
          apiKey,
          { method: "DELETE" },
        );
        disconnectedIds.push(remoteId);
      } catch (err) {
        if (err instanceof ComposioHttpError && err.status === 404) {
          // Already removed or OAuth was never completed
        } else if (!slot) {
          throw err;
        }
      }
    }
  }

  if (!slot && disconnectedIds.length === 0) {
    const err = new Error(`Account slot not found: ${cleanId}`) as Error & { status?: number };
    err.status = 404;
    throw err;
  }

  if (idx >= 0) {
    slots.splice(idx, 1);
    writeComposioConfig(store.dataDir, { ...cfg, accountSlots: slots });
  }

  return {
    ok: true,
    slotId: cleanId,
    ...(slot?.appSlug ? { appSlug: slot.appSlug } : {}),
    disconnectedIds,
  };
}

export async function disconnectComposioApp(
  store: ThreePaceStore,
  slug: string,
  accountId?: string,
): Promise<{ ok: true; slug: string; disconnectedIds: string[] }> {
  const canonicalSlug = canonicalizeToolkitSlug(slug);
  const cfg = loadComposioConfig(store);

  if (isLocalMacAppleSlug(canonicalSlug)) {
    const persistedSlots = cfg.accountSlots ?? [];
    const removedIds: string[] = [];
    const nextSlots = persistedSlots.filter((s) => {
      const matchSlug = canonicalizeToolkitSlug(s.appSlug) === canonicalSlug;
      const matchAcc = accountId?.trim()
        ? s.id === accountId.trim() || s.connectedAccountId === accountId.trim()
        : true;
      if (matchSlug && matchAcc) {
        removedIds.push(s.id);
        return false;
      }
      return true;
    });
    if (nextSlots.length !== persistedSlots.length) {
      writeComposioConfig(store.dataDir, { ...cfg, accountSlots: nextSlots });
    }
    return {
      ok: true,
      slug: canonicalSlug,
      disconnectedIds: removedIds,
    };
  }

  const apiKey = resolveEffectiveApiKey(cfg, store.dataDir);
  if (!apiKey) {
    throw new Error("尚未配置 Composio API Key");
  }

  const base = composioApiBase();
  const v3Base = composioToolkitsApiBase();
  const persistedSlots = cfg.accountSlots ?? [];
  const targetIdSet = new Set<string>();

  if (accountId?.trim()) {
    const cleanAcc = accountId.trim();
    const matchedSlot = persistedSlots.find((s) => s.id === cleanAcc || s.connectedAccountId === cleanAcc);
    if (matchedSlot?.connectedAccountId) {
      targetIdSet.add(matchedSlot.connectedAccountId);
    } else {
      targetIdSet.add(cleanAcc);
    }
  } else {
    const allUserIds = Array.from(
      new Set([
        cfg.userId,
        ...persistedSlots
          .filter((s) => canonicalizeToolkitSlug(s.appSlug) === canonicalSlug)
          .map((s) => s.userId),
      ]),
    );
    const batches = await Promise.all(
      allUserIds.map((uid) =>
        composioFetchJson<unknown>(
          `${base}/connected_accounts?user_ids=${encodeURIComponent(uid)}&limit=100`,
          apiKey,
        ).catch(() => null),
      ),
    );
    let anyFetched = false;
    for (const res of batches) {
      if (!res) continue;
      anyFetched = true;
      for (const acc of unwrapItems(res.data)) {
        const accSlug = extractAccountSlug(acc);
        const id = String(acc.id ?? acc.nanoid ?? "").trim();
        if (id && accSlug === canonicalSlug) {
          targetIdSet.add(id);
        }
      }
    }
    if (!anyFetched) {
      const v3Res = await composioFetchJson<unknown>(`${v3Base}/connected_accounts?limit=100`, apiKey).catch(() => null);
      for (const acc of v3Res ? unwrapItems(v3Res.data) : []) {
        const accSlug = extractAccountSlug(acc);
        const id = String(acc.id ?? acc.nanoid ?? "").trim();
        if (id && accSlug === canonicalSlug) {
          targetIdSet.add(id);
        }
      }
    }
  }

  const targetIds = Array.from(targetIdSet);
  for (const id of targetIds) {
    await composioFetchJson<unknown>(
      `${base}/connected_accounts/${encodeURIComponent(id)}?revoke_on_delete=true`,
      apiKey,
      { method: "DELETE" },
    );
  }

  // Prune removed slots from composio.json
  if (persistedSlots.length > 0) {
    const nextSlots = persistedSlots.filter((s) => {
      if (accountId?.trim()) {
        const cleanAcc = accountId.trim();
        return s.id !== cleanAcc && s.connectedAccountId !== cleanAcc;
      }
      return canonicalizeToolkitSlug(s.appSlug) !== canonicalSlug;
    });
    if (nextSlots.length !== persistedSlots.length) {
      writeComposioConfig(store.dataDir, { ...cfg, accountSlots: nextSlots });
    }
  }

  return {
    ok: true,
    slug: canonicalSlug,
    disconnectedIds: targetIds,
  };
}

export async function relayComposioMcp(
  store: ThreePaceStore,
  rpcBody: Record<string, unknown>,
): Promise<unknown> {
  const session = await ensureComposioSession(store);
  if (!isAllowedComposioUrl(session.mcpUrl)) {
    throw new Error("不受信任的 Composio MCP 地址");
  }

  const res = await fetch(session.mcpUrl, {
    method: "POST",
    signal: AbortSignal.timeout(30_000),
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      "x-api-key": session.apiKey,
    },
    body: JSON.stringify(rpcBody),
  });

  const text = await res.text();
  if (!res.ok) {
    throw new ComposioHttpError(res.status, `Composio MCP 调用失败 (HTTP ${res.status})`);
  }

  const contentType = (res.headers.get("content-type") ?? "").toLowerCase();
  if (contentType.includes("text/event-stream") || text.startsWith("event:") || text.startsWith("data:")) {
    const lines = text.split(/\r?\n/);
    for (let i = lines.length - 1; i >= 0; i--) {
      const line = lines[i]!.trim();
      if (line.startsWith("data:")) {
        const dataStr = line.slice(5).trim();
        if (dataStr) {
          try {
            return JSON.parse(dataStr);
          } catch {
            // Try earlier data line
          }
        }
      }
    }
  }

  return text.trim() ? JSON.parse(text) : { ok: true };
}
