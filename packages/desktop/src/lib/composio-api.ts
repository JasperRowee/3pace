export type ComposioCategory = "谷歌套件" | "办公协作" | "研发设计" | "社交消息" | "商业财务";

export interface ComposioAccountSummary {
  id: string;
  alias?: string;
  status: string;
}

export interface ComposioAppItem {
  slug: string;
  name: string;
  category: ComposioCategory;
  description: string;
  connected: boolean;
  pending: boolean;
  status: string;
  accounts: ComposioAccountSummary[];
}

export interface ComposioStatusResponse {
  ok: boolean;
  configured: boolean;
  keyHint: string | null;
  mcpUrl: string | null;
  apps: ComposioAppItem[];
  error?: string;
  offline?: boolean;
}

export interface ComposioAuthorizeResponse {
  ok: boolean;
  slug?: string;
  redirectUrl?: string;
  connectedAccountId?: string;
  error?: string;
}

export interface ComposioDisconnectResponse {
  ok: boolean;
  slug?: string;
  disconnectedIds?: string[];
  error?: string;
}

const FALLBACK_CATALOG_SEEDS: ReadonlyArray<Pick<ComposioAppItem, "slug" | "name" | "category" | "description">> = [
  { slug: "gmail", name: "Gmail", category: "谷歌套件", description: "收发邮件、检索收件箱会话与自动起草回复" },
  { slug: "googlecalendar", name: "Google Calendar", category: "谷歌套件", description: "查看日程安排、创建会议邀请与空闲时段协调" },
  { slug: "googlesheets", name: "Google Sheets", category: "谷歌套件", description: "读写云端电子表格、批量追加数据与同步公式" },
  { slug: "googledocs", name: "Google Docs", category: "谷歌套件", description: "创建、读取与结构化更新云端协作文档" },
  { slug: "googledrive", name: "Google Drive", category: "谷歌套件", description: "检索云盘目录、管理文件权限与跨目录归档" },
  { slug: "youtube", name: "YouTube", category: "谷歌套件", description: "查询频道视频、字幕文稿、播放列表与数据表现" },

  { slug: "notion", name: "Notion", category: "办公协作", description: "检索知识库页面、同步笔记块与读写数据库条目" },
  { slug: "airtable", name: "Airtable", category: "办公协作", description: "查询多维数据表视图、筛选记录与自动化字段更新" },
  { slug: "dropbox", name: "Dropbox", category: "办公协作", description: "同步云端文件夹、搜索共享文件与生成访问链接" },
  { slug: "lark", name: "飞书 / Lark", category: "办公协作", description: "连接飞书文档、多维表格、日历与群组消息通知" },
  { slug: "asana", name: "Asana", category: "办公协作", description: "追踪项目任务、更新负责人节点与同步里程碑进度" },
  { slug: "trello", name: "Trello", category: "办公协作", description: "读取看板列表、移动任务卡片与管理检查清单" },
  { slug: "zapier", name: "Zapier", category: "办公协作", description: "触发跨应用自动化工作流与外部 Webhook 动作" },

  { slug: "github", name: "GitHub", category: "研发设计", description: "管理仓库 Issue、审查 Pull Request、查看提交与评论" },
  { slug: "linear", name: "Linear", category: "研发设计", description: "同步研发需求单、迭代周期状态与自动分派任务" },
  { slug: "jira", name: "Jira", category: "研发设计", description: "查询敏捷看板工单、更新流转状态与编写缺陷跟进" },
  { slug: "figma", name: "Figma", category: "研发设计", description: "读取设计稿文件树、组件节点元数据与评审评论" },
  { slug: "sentry", name: "Sentry", category: "研发设计", description: "拉取线上异常堆栈、错误频次趋势与告警事件状态" },
  { slug: "posthog", name: "PostHog", category: "研发设计", description: "查询产品漏斗分析、事件洞察、实验开关与用户分群" },

  { slug: "slack", name: "Slack", category: "社交消息", description: "读取工作区频道讨论、检索历史消息与发送团队摘要" },
  { slug: "discord", name: "Discord", category: "社交消息", description: "管理社区服务器频道、读取讨论串与推送通知消息" },
  { slug: "telegram", name: "Telegram", category: "社交消息", description: "收发频道与群组动态、处理私聊指令与即时提醒推送" },
  { slug: "whatsapp", name: "WhatsApp", category: "社交消息", description: "通过商业会话接口发送客户通知、模板消息与跟进" },
  { slug: "twitter", name: "X / Twitter", category: "社交消息", description: "检索时间线动态、发布推文串与监测互动提及" },
  { slug: "reddit", name: "Reddit", category: "社交消息", description: "浏览社区版块热帖、检索行业讨论与跟进评论动态" },

  { slug: "stripe", name: "Stripe", category: "商业财务", description: "查询收款订单、订阅账单、客户流水与退款状态" },
  { slug: "hubspot", name: "HubSpot", category: "商业财务", description: "同步 CRM 客户档案、销售线索漏斗与跟进记录" },
  { slug: "salesforce", name: "Salesforce", category: "商业财务", description: "检索企业客户商机、联系人记录与销售阶段报表" },
];

export function createInitialComposioStatus(): ComposioStatusResponse {
  return {
    ok: true,
    configured: false,
    keyHint: null,
    mcpUrl: null,
    apps: FALLBACK_CATALOG_SEEDS.map((seed) => ({
      ...seed,
      connected: false,
      pending: false,
      status: "DISCONNECTED",
      accounts: [],
    })),
  };
}

const API_ORIGIN =
  typeof window !== "undefined" && window.location.protocol === "file:" ? "http://127.0.0.1:19300" : "";

async function reqComposioJson<T = unknown>(
  path: string,
  init?: RequestInit,
): Promise<{ ok: boolean; status: number; data: T | null }> {
  try {
    const res = await fetch(`${API_ORIGIN}${path}`, {
      ...init,
      headers: {
        "Content-Type": "application/json",
        ...(init?.headers ?? {}),
      },
    });
    const text = await res.text();
    return {
      ok: res.ok,
      status: res.status,
      data: text ? (JSON.parse(text) as T) : null,
    };
  } catch {
    return { ok: false, status: 0, data: null };
  }
}

export const composioApi = {
  async fetchStatus(): Promise<ComposioStatusResponse> {
    const res = await reqComposioJson<ComposioStatusResponse>("/api/composio/status");
    if (res.data && Array.isArray(res.data.apps)) {
      return res.data;
    }
    return {
      ...createInitialComposioStatus(),
      ok: false,
      offline: res.status === 0,
      error:
        res.status === 404
          ? "本机服务尚未加载 Composio 接口，请重启服务端后重试"
          : res.status === 0
            ? "无法连接本机服务，请确认 @3pace/server 正在运行"
            : `读取应用连接状态失败 (HTTP ${res.status})`,
    };
  },

  async saveConfig(payload: {
    apiKey?: string;
    clear?: boolean;
  }): Promise<ComposioStatusResponse> {
    const res = await reqComposioJson<ComposioStatusResponse & { error?: string }>("/api/composio/config", {
      method: "POST",
      body: JSON.stringify(payload),
    });
    if (res.data && Array.isArray(res.data.apps)) {
      return res.data;
    }
    return {
      ...createInitialComposioStatus(),
      ok: false,
      error: res.data?.error ?? `保存 Composio 配置失败 (HTTP ${res.status})`,
    };
  },

  async authorize(slug: string, alias?: string): Promise<ComposioAuthorizeResponse> {
    const res = await reqComposioJson<ComposioAuthorizeResponse>("/api/composio/authorize", {
      method: "POST",
      body: JSON.stringify({ slug, ...(alias ? { alias } : {}) }),
    });
    if (res.data) return res.data;
    return { ok: false, error: `发起授权失败 (HTTP ${res.status})` };
  },

  async disconnect(slug: string, accountId?: string): Promise<ComposioDisconnectResponse> {
    if (accountId) {
      const res = await reqComposioJson<ComposioDisconnectResponse>("/api/composio/disconnect", {
        method: "POST",
        body: JSON.stringify({ slug, accountId }),
      });
      return res.data ?? { ok: false, error: `断开连接失败 (HTTP ${res.status})` };
    }
    const delRes = await reqComposioJson<ComposioDisconnectResponse>(
      `/api/composio/connections/${encodeURIComponent(slug)}`,
      { method: "DELETE" },
    );
    if (delRes.ok && delRes.data) return delRes.data;
    const fallback = await reqComposioJson<ComposioDisconnectResponse>("/api/composio/disconnect", {
      method: "POST",
      body: JSON.stringify({ slug }),
    });
    return fallback.data ?? delRes.data ?? { ok: false, error: `断开连接失败 (HTTP ${delRes.status})` };
  },

  async relayMcp(rpcBody: Record<string, unknown>): Promise<{ ok: boolean; data: unknown; error?: string }> {
    const res = await reqComposioJson<unknown>("/api/composio/mcp", {
      method: "POST",
      body: JSON.stringify(rpcBody),
    });
    if (res.ok) return { ok: true, data: res.data };
    const errObj = res.data && typeof res.data === "object" ? (res.data as Record<string, unknown>) : {};
    return {
      ok: false,
      data: null,
      error: typeof errObj.error === "string" ? errObj.error : `MCP 调用失败 (HTTP ${res.status})`,
    };
  },
};
