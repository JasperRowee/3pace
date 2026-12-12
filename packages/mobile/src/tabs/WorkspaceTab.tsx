import React, { useEffect, useMemo, useState } from "react";
import type { ActionCardPayload, AppBootstrapSnapshot, DocItem } from "@3pace/shared";
import { BotAvatar } from "@3pace/ui";
import {
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  Check,
  ChevronDown,
  ChevronRight,
  Cpu,
  ExternalLink,
  FileCheck2,
  FileCode2,
  FileText,
  FolderPlus,
  Globe,
  Link2,
  Mail,
  Pencil,
  Play,
  Plus,
  Search,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  Upload,
  Users,
  X,
} from "lucide-react";
import { getAuthHeaders, resolveAuthedMediaUrl, type MobileApiClient } from "../api.ts";
import { MobileFileThumb, prefetchWorkspaceThumbs } from "../components/MobileFileThumb.tsx";
import { SwipeBackScreen } from "../components/SwipeBackScreen.tsx";
import { formatShortTime } from "../format.ts";
import { MobileRootHeader, type ConnectionState } from "../MobileHeader.tsx";
import { MobileModelLabSheet } from "./MobileModelLabSheet.tsx";

export interface WorkspaceTabProps {
  snapshot: AppBootstrapSnapshot;
  api: MobileApiClient;
  apiBase: string;
  connectionState?: ConnectionState;
  routineEnabledOverrides: Record<string, boolean>;
  routineLastRunOverrides: Record<string, number>;
  miniAppSignedInOverrides: Record<string, boolean>;
  cardStatusOverrides: Record<string, ActionCardPayload["status"]>;
  onToggleRoutineLocal: (routineId: string, enabled: boolean) => void;
  onMarkRoutineRanLocal: (routineId: string) => void;
  onToggleMiniAppSignedInLocal: (appId: string, signedIn: boolean) => void;
  onResolveCardLocal: (cardId: string, status: Exclude<ActionCardPayload["status"], "pending">) => void;
  onOpenDoc: (docId: string) => void;
  onOpenLocalFile: (filePath: string, title: string, folderId?: string) => void;
  onOpenMiniApp: (appId: string) => void;
  onOpenThread: (threadId: string) => void;
  onOpenMe?: () => void;
}

type ActiveSubView = null | "docs" | "model_lab" | "workflows" | "skills" | "mcp" | "miniapps" | "project";

type NativeMailProviderId = "gmail" | "outlook" | "icloud" | "qq" | "163" | "custom";
interface NativeMailPreset {
  id: NativeMailProviderId;
  cardTitle: string;
  subtitle: string;
  imapHost: string;
  imapPort: number;
  smtpHost: string;
  smtpPort: number;
  placeholder: string;
  hint: string;
}
interface NativeMailAccount {
  id: string;
  email: string;
  label?: string;
  provider?: string;
  imapHost?: string;
  status?: string;
}

const NATIVE_MAIL_PRESETS: readonly NativeMailPreset[] = [
  {
    id: "gmail",
    cardTitle: "Gmail",
    subtitle: "Google 邮箱直连 · App 密码",
    imapHost: "imap.gmail.com",
    imapPort: 993,
    smtpHost: "smtp.gmail.com",
    smtpPort: 587,
    placeholder: "name@gmail.com",
    hint: "前往 Google 账号 → 安全 → 两步验证 → 应用专用密码",
  },
  {
    id: "outlook",
    cardTitle: "Outlook",
    subtitle: "Microsoft 365 / Hotmail",
    imapHost: "outlook.office365.com",
    imapPort: 993,
    smtpHost: "smtp.office365.com",
    smtpPort: 587,
    placeholder: "name@outlook.com",
    hint: "在 Microsoft 账号安全设置开启 IMAP 并生成应用密码",
  },
  {
    id: "icloud",
    cardTitle: "iCloud 邮箱",
    subtitle: "Apple iCloud · App 专用密码",
    imapHost: "imap.mail.me.com",
    imapPort: 993,
    smtpHost: "smtp.mail.me.com",
    smtpPort: 587,
    placeholder: "name@icloud.com",
    hint: "前往 appleid.apple.com → 登录与安全 → 生成 App 专用密码",
  },
  {
    id: "qq",
    cardTitle: "QQ 邮箱",
    subtitle: "QQ / 腾讯邮箱 · 授权码",
    imapHost: "imap.qq.com",
    imapPort: 993,
    smtpHost: "smtp.qq.com",
    smtpPort: 465,
    placeholder: "123456@qq.com",
    hint: "QQ 邮箱网页版 → 设置 → 账户 → 开启 IMAP 并获取 16 位授权码",
  },
  {
    id: "163",
    cardTitle: "网易 163",
    subtitle: "163 / 126 邮箱 · 授权密码",
    imapHost: "imap.163.com",
    imapPort: 993,
    smtpHost: "smtp.163.com",
    smtpPort: 465,
    placeholder: "name@163.com",
    hint: "网易邮箱网页版 → 设置 → POP3/SMTP/IMAP → 新增授权密码",
  },
  {
    id: "custom",
    cardTitle: "自定义企业邮",
    subtitle: "飞书 / 腾讯企业邮 / 自建",
    imapHost: "",
    imapPort: 993,
    smtpHost: "",
    smtpPort: 465,
    placeholder: "name@company.com",
    hint: "填写服务商提供的 IMAP / SMTP 主机地址与端口",
  },
];

function matchMailPresetId(acc: NativeMailAccount): NativeMailProviderId {
  const p = String(acc.provider ?? "").toLowerCase();
  const h = String(acc.imapHost ?? "").toLowerCase();
  if (p === "gmail" || h.includes("gmail")) return "gmail";
  if (p === "outlook" || h.includes("office365") || h.includes("outlook")) return "outlook";
  if (p === "icloud" || h.includes("mail.me.com") || h.includes("icloud")) return "icloud";
  if (p === "qq" || h.includes("qq.com")) return "qq";
  if (p === "163" || h.includes("163.com") || h.includes("126.com")) return "163";
  return "custom";
}
type FileScopeFilter = "all" | "folder" | "pdf" | "doc" | "sheet" | "canvas" | "image";

type ExtendedDoc = DocItem & {
  fileUrl?: string;
  fileName?: string;
  fileSizeBytes?: number;
  fileMime?: string;
  pdfUrl?: string;
  pdfSizeBytes?: number;
  deletedAt?: number | null;
};

interface WorkflowNetNodeItem {
  id: string;
  type?: string;
  label?: string;
  x?: number;
  y?: number;
  config?: {
    botId?: string;
    botName?: string;
    instruction?: string;
    triggerKind?: string;
    [k: string]: unknown;
  };
}

interface WorkflowNetItem {
  id: string;
  name: string;
  description?: string;
  enabled?: boolean;
  builtIn?: boolean;
  nodes?: WorkflowNetNodeItem[];
  edges?: Array<{ id: string; source: string; target: string }>;
}

interface WorkflowDraftStep {
  id: string;
  title: string;
  botId: string;
  instruction: string;
}

interface SkillListItem {
  id: string;
  name: string;
  slug?: string;
  description?: string;
  category?: string | null;
  installed?: boolean;
  contentMd?: string;
}

interface McpServerListItem {
  id: string;
  name: string;
  transport?: "http" | "stdio" | string;
  commandOrUrl?: string;
  url?: string;
  command?: string;
  enabled?: boolean;
  status?: string;
  toolCount?: number;
  toolsCount?: number;
}

interface MiniAppAutomationItem {
  id: string;
  name: string;
  trigger?: "manual" | "schedule";
  schedule?: string;
  prompt?: string;
  enabled?: boolean;
  lastStatus?: string;
}

interface MiniAppListItem {
  id: string;
  name: string;
  description?: string;
  kind?: string;
  url?: string;
  cachedIconDataUrl?: string;
  sessionSignedIn?: boolean;
  automations?: MiniAppAutomationItem[];
}

interface MobileComposioAppItem {
  slug: string;
  name: string;
  category: string;
  description: string;
  monogram: string;
  connected: boolean;
  pending: boolean;
  accountCount: number;
}

const CURATED_OAUTH_APPS: ReadonlyArray<Pick<MobileComposioAppItem, "slug" | "name" | "category" | "description" | "monogram">> = [
  { slug: "github", name: "GitHub", category: "研发", description: "仓库、Issue 与 PR", monogram: "GH" },
  { slug: "notion", name: "Notion", category: "协作", description: "知识库与数据库", monogram: "N" },
  { slug: "linear", name: "Linear", category: "研发", description: "需求单与迭代周期", monogram: "LN" },
  { slug: "slack", name: "Slack", category: "消息", description: "频道讨论与通知", monogram: "SL" },
  { slug: "figma", name: "Figma", category: "设计", description: "设计稿与评审评论", monogram: "FG" },
  { slug: "googlecalendar", name: "Google Calendar", category: "日程", description: "日程安排与会议邀请", monogram: "GC" },
  { slug: "googledrive", name: "Google Drive", category: "云盘", description: "云盘目录与文件归档", monogram: "GD" },
  { slug: "lark", name: "飞书", category: "协作", description: "飞书文档与多维表格", monogram: "飞" },
];

function extractMiniAppHost(rawUrl?: string): string {
  if (!rawUrl) return "";
  try {
    const u = new URL(rawUrl);
    return u.host.replace(/^www\./i, "");
  } catch {
    return rawUrl.replace(/^https?:\/\//i, "").split("/")[0] || rawUrl;
  }
}

function getMiniAppMonogram(name?: string | null): string {
  const trimmed = (name ?? "").trim();
  if (!trimmed) return "A";
  const first = trimmed[0]!;
  return /[a-z0-9]/i.test(first) ? trimmed.slice(0, 2).toUpperCase() : first;
}

type SnapshotExt = AppBootstrapSnapshot & {
  workflowNets?: WorkflowNetItem[];
  skills?: SkillListItem[];
  mcpServers?: McpServerListItem[];
};

const TAB_SCROLL_PAD =
  "calc(var(--m-tabbar-h, 88px) + max(var(--tp-safe-bottom, 0px), env(safe-area-inset-bottom, 0px), 16px))";

function isImageDoc(doc: ExtendedDoc): boolean {
  const mime = (doc.fileMime || "").toLowerCase();
  const name = (doc.fileName || doc.title || "").toLowerCase();
  return mime.startsWith("image/") || /\.(png|jpe?g|webp|gif|svg|heic)$/i.test(name);
}

function formatBytes(bytes?: number): string {
  if (!bytes || bytes <= 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function WorkspaceTab({
  snapshot,
  apiBase,
  connectionState,
  onOpenDoc,
  onOpenMiniApp,
  onOpenThread,
  onOpenMe,
}: WorkspaceTabProps) {
  const snapExt = snapshot as SnapshotExt;
  const [subView, setSubView] = useState<ActiveSubView>(null);
  const [activeProjectId, setActiveProjectId] = useState<string | null>(null);

  // Native Mail Direct-Connect (6 brand cards)
  const [nativeMailAccounts, setNativeMailAccounts] = useState<NativeMailAccount[]>([]);
  const [mailModalPreset, setMailModalPreset] = useState<NativeMailPreset | null>(null);
  const [mailEmail, setMailEmail] = useState("");
  const [mailPassword, setMailPassword] = useState("");
  const [mailImapHost, setMailImapHost] = useState("");
  const [mailImapPort, setMailImapPort] = useState("993");
  const [mailSmtpHost, setMailSmtpHost] = useState("");
  const [mailSmtpPort, setMailSmtpPort] = useState("587");
  const [mailSubmitting, setMailSubmitting] = useState(false);
  const [mailFeedback, setMailFeedback] = useState<string | null>(null);

  // Composio / Third-Party OAuth Direct-Connect state
  const [composioApps, setComposioApps] = useState<MobileComposioAppItem[]>(() =>
    CURATED_OAUTH_APPS.map((a) => ({ ...a, connected: false, pending: false, accountCount: 0 })),
  );
  const [composioConfigured, setComposioConfigured] = useState<boolean>(true);
  const [composioLoading, setComposioLoading] = useState(false);
  const [composioBusySlug, setComposioBusySlug] = useState<string | null>(null);
  const [composioAuthorizingUrls, setComposioAuthorizingUrls] = useState<Record<string, string>>({});
  const [composioFeedback, setComposioFeedback] = useState<string | null>(null);

  const loadComposioStatus = async (silent = false) => {
    if (!silent) setComposioLoading(true);
    try {
      const res = await fetch(`${apiBase}/api/composio/status`, { headers: getAuthHeaders() });
      if (!res.ok) return;
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        configured?: boolean;
        apps?: Array<{
          slug: string;
          name: string;
          category?: string;
          description?: string;
          connected?: boolean;
          pending?: boolean;
          accounts?: unknown[];
        }>;
      } | null;
      if (!data) return;
      if (typeof data.configured === "boolean") {
        setComposioConfigured(data.configured);
      }
      if (Array.isArray(data.apps)) {
        const bySlug = new Map(data.apps.map((a) => [String(a.slug).toLowerCase(), a]));
        const curatedSlugs = new Set(CURATED_OAUTH_APPS.map((c) => c.slug));
        const merged: MobileComposioAppItem[] = CURATED_OAUTH_APPS.map((seed) => {
          const live = bySlug.get(seed.slug);
          return {
            ...seed,
            connected: Boolean(live?.connected),
            pending: Boolean(live?.pending),
            accountCount: Array.isArray(live?.accounts) ? live!.accounts.length : live?.connected ? 1 : 0,
          };
        });
        // Also surface any extra connected apps from Mac server
        for (const live of data.apps) {
          const slug = String(live.slug || "").toLowerCase();
          if (!slug || curatedSlugs.has(slug) || !live.connected) continue;
          merged.push({
            slug,
            name: live.name || slug,
            category: live.category || "应用",
            description: live.description || "第三方应用连接",
            monogram: getMiniAppMonogram(live.name || slug),
            connected: true,
            pending: Boolean(live.pending),
            accountCount: Array.isArray(live.accounts) ? live.accounts.length : 1,
          });
        }
        setComposioApps(merged);
        setComposioAuthorizingUrls((prev) => {
          const keys = Object.keys(prev);
          if (keys.length === 0) return prev;
          let changed = false;
          const next: Record<string, string> = {};
          for (const k of keys) {
            const matched = merged.find((m) => m.slug === k);
            if (matched?.connected) {
              changed = true;
            } else if (prev[k]) {
              next[k] = prev[k]!;
            }
          }
          return changed ? next : prev;
        });
      }
    } catch {
      // keep curated fallback
    } finally {
      if (!silent) setComposioLoading(false);
    }
  };

  useEffect(() => {
    if (subView !== "mcp") return;
    let cancelled = false;
    void fetch(`${apiBase}/api/mail-hub/accounts`, { headers: getAuthHeaders() })
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (!cancelled && data && Array.isArray(data.accounts)) {
          setNativeMailAccounts(data.accounts as NativeMailAccount[]);
        }
      })
      .catch(() => {});
    void loadComposioStatus(false);
    return () => {
      cancelled = true;
    };
  }, [subView, apiBase]);

  // Poll Composio status while any OAuth authorization is in flight
  const hasComposioAuthorizing =
    Object.keys(composioAuthorizingUrls).length > 0 || composioApps.some((a) => a.pending);

  useEffect(() => {
    if (subView !== "mcp" || !hasComposioAuthorizing) return;
    const timer = window.setInterval(() => {
      void loadComposioStatus(true);
    }, 3000);
    const onFocusOrVisible = () => {
      if (document.visibilityState !== "hidden") {
        void loadComposioStatus(true);
      }
    };
    window.addEventListener("focus", onFocusOrVisible);
    document.addEventListener("visibilitychange", onFocusOrVisible);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", onFocusOrVisible);
      document.removeEventListener("visibilitychange", onFocusOrVisible);
    };
  }, [subView, hasComposioAuthorizing, apiBase]);

  const handleConnectComposioApp = async (app: MobileComposioAppItem) => {
    if (composioBusySlug) return;
    // If already authorizing and we have a redirectUrl, reopen it directly
    const existingUrl = composioAuthorizingUrls[app.slug];
    if (existingUrl && !app.connected) {
      window.open(existingUrl, "_blank", "noopener,noreferrer");
      return;
    }
    setComposioBusySlug(app.slug);
    setComposioFeedback(null);
    try {
      const res = await fetch(`${apiBase}/api/composio/connect`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...getAuthHeaders() },
        body: JSON.stringify({ appSlug: app.slug }),
      });
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        redirectUrl?: string;
        error?: string;
      } | null;
      if (!res.ok || !data?.ok) {
        setComposioFeedback(
          data?.error ||
            (!composioConfigured
              ? `请先在 Mac 端配置 Composio API Key，再连接 ${app.name}`
              : `发起 ${app.name} 授权失败`),
        );
        return;
      }
      if (data.redirectUrl) {
        setComposioAuthorizingUrls((prev) => ({ ...prev, [app.slug]: data.redirectUrl! }));
        window.open(data.redirectUrl, "_blank", "noopener,noreferrer");
      }
      await loadComposioStatus(true);
    } catch {
      setComposioFeedback(`无法连接 Mac 服务，发起 ${app.name} 授权失败`);
    } finally {
      setComposioBusySlug(null);
    }
  };

  const handleDisconnectComposioApp = async (app: MobileComposioAppItem) => {
    if (composioBusySlug) return;
    setComposioBusySlug(app.slug);
    setComposioFeedback(null);
    try {
      const res = await fetch(`${apiBase}/api/composio/disconnect`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...getAuthHeaders() },
        body: JSON.stringify({ slug: app.slug }),
      });
      const data = (await res.json().catch(() => null)) as { ok?: boolean; error?: string } | null;
      if (!res.ok || !data?.ok) {
        setComposioFeedback(data?.error || `断开 ${app.name} 失败`);
        return;
      }
      setComposioApps((prev) =>
        prev.map((item) =>
          item.slug === app.slug ? { ...item, connected: false, pending: false, accountCount: 0 } : item,
        ),
      );
      await loadComposioStatus(true);
    } catch {
      setComposioFeedback(`网络异常，断开 ${app.name} 失败`);
    } finally {
      setComposioBusySlug(null);
    }
  };

  const openMailPresetModal = (preset: NativeMailPreset) => {
    setMailModalPreset(preset);
    setMailEmail("");
    setMailPassword("");
    setMailImapHost(preset.imapHost);
    setMailImapPort(String(preset.imapPort));
    setMailSmtpHost(preset.smtpHost);
    setMailSmtpPort(String(preset.smtpPort));
    setMailFeedback(null);
  };

  const handleSaveNativeMail = async () => {
    if (!mailModalPreset || mailSubmitting) return;
    const email = (mailEmail ?? "").trim();
    const password = (mailPassword ?? "").trim();
    const imapHost = (mailImapHost ?? "").trim();
    if (!email || !password || !imapHost) {
      setMailFeedback("请填写完整邮箱地址、密码/授权码与 IMAP 主机");
      return;
    }
    setMailSubmitting(true);
    setMailFeedback(null);
    try {
      const res = await fetch(`${apiBase}/api/mail-hub/accounts`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...getAuthHeaders() },
        body: JSON.stringify({
          provider: mailModalPreset.id,
          label: mailModalPreset.cardTitle,
          email,
          password,
          imapHost,
          imapPort: Number(mailImapPort) || 993,
          smtpHost: (mailSmtpHost ?? "").trim() || imapHost.replace(/^imap\./i, "smtp."),
          smtpPort: Number(mailSmtpPort) || 587,
        }),
      });
      const data = await res.json().catch(() => null);
      if (res.ok && data?.ok !== false) {
        const listRes = await fetch(`${apiBase}/api/mail-hub/accounts`, { headers: getAuthHeaders() });
        const listData = await listRes.json().catch(() => null);
        if (listData && Array.isArray(listData.accounts)) {
          setNativeMailAccounts(listData.accounts as NativeMailAccount[]);
        }
        setMailModalPreset(null);
      } else {
        setMailFeedback(data?.error || "连接失败，请检查账号或授权码");
      }
    } catch {
      setMailFeedback("网络异常，连接邮箱失败");
    } finally {
      setMailSubmitting(false);
    }
  };

  const handleDisconnectNativeMail = async (accId: string) => {
    try {
      await fetch(`${apiBase}/api/mail-hub/accounts/${encodeURIComponent(accId)}`, {
        method: "DELETE",
        headers: getAuthHeaders(),
      });
      setNativeMailAccounts((prev) => prev.filter((a) => a.id !== accId));
    } catch {
      // ignore
    }
  };

  // New Mobile Files Center state
  const [currentFolderId, setCurrentFolderId] = useState<string | null>(null);
  const [fileScope, setFileScope] = useState<FileScopeFilter>("all");
  const [fileSearch, setFileSearch] = useState("");
  const [fileAddOpen, setFileAddOpen] = useState(false);

  // Skills & Thinking Presets editing state
  const [skillQuery, setSkillQuery] = useState("");
  const [skillFilter, setSkillFilter] = useState<"all" | "enabled" | "disabled">("all");
  const [localAddedSkills, setLocalAddedSkills] = useState<SkillListItem[]>([]);
  const [skillEdits, setSkillEdits] = useState<Record<string, Partial<SkillListItem>>>({});
  const [deletedSkillIds, setDeletedSkillIds] = useState<Record<string, boolean>>({});
  const [editingSkillId, setEditingSkillId] = useState<string | null>(null);
  const [editSkillName, setEditSkillName] = useState("");
  const [editSkillDesc, setEditSkillDesc] = useState("");
  const [editSkillContentMd, setEditSkillContentMd] = useState("");
  const [loadingSkillMd, setLoadingSkillMd] = useState(false);
  const [mountBotSkillId, setMountBotSkillId] = useState<string | null>(null);
  const [botSkillIdsOverride, setBotSkillIdsOverride] = useState<Record<string, string[]>>({});

  // Workflows editing & run state
  const [localAddedWorkflows, setLocalAddedWorkflows] = useState<WorkflowNetItem[]>([]);
  const [workflowEdits, setWorkflowEdits] = useState<Record<string, Partial<WorkflowNetItem>>>({});
  const [deletedWorkflowIds, setDeletedWorkflowIds] = useState<Record<string, boolean>>({});
  const [wfEditorOpen, setWfEditorOpen] = useState(false);
  const [wfEditingId, setWfEditingId] = useState<string | null>(null);
  const [wfDraftName, setWfDraftName] = useState("");
  const [wfDraftDesc, setWfDraftDesc] = useState("");
  const [wfDraftSteps, setWfDraftSteps] = useState<WorkflowDraftStep[]>([]);
  const [wfSaving, setWfSaving] = useState(false);
  const [wfRunStatusMap, setWfRunStatusMap] = useState<Record<string, { status: "running" | "ok" | "err"; text: string }>>({});
  const [wfNotice, setWfNotice] = useState<string | null>(null);

  // MCP Servers CRUD & expand state
  const [localAddedMcp, setLocalAddedMcp] = useState<McpServerListItem[]>([]);
  const [mcpEdits, setMcpEdits] = useState<Record<string, Partial<McpServerListItem>>>({});
  const [deletedMcpIds, setDeletedMcpIds] = useState<Record<string, boolean>>({});
  const [expandedMcpId, setExpandedMcpId] = useState<string | null>(null);
  const [mcpModalOpen, setMcpModalOpen] = useState(false);
  const [mcpDraftName, setMcpDraftName] = useState("");
  const [mcpDraftTransport, setMcpDraftTransport] = useState<"http" | "stdio">("http");
  const [mcpDraftCommandOrUrl, setMcpDraftCommandOrUrl] = useState("");
  const [mcpSubmitting, setMcpSubmitting] = useState(false);
  const [mcpFeedback, setMcpFeedback] = useState<string | null>(null);

  // MiniApps CRUD & Editor state
  const [localAddedMiniApps, setLocalAddedMiniApps] = useState<MiniAppListItem[]>([]);
  const [miniAppEdits, setMiniAppEdits] = useState<Record<string, Partial<MiniAppListItem>>>({});
  const [deletedMiniAppIds, setDeletedMiniAppIds] = useState<Record<string, boolean>>({});
  const [miniAppModalOpen, setMiniAppModalOpen] = useState(false);
  const [editingMiniAppId, setEditingMiniAppId] = useState<string | null>(null);
  const [miniAppDraftName, setMiniAppDraftName] = useState("");
  const [miniAppDraftUrl, setMiniAppDraftUrl] = useState("");
  const [miniAppDraftDesc, setMiniAppDraftDesc] = useState("");
  const [miniAppDraftAutomations, setMiniAppDraftAutomations] = useState<MiniAppAutomationItem[]>([]);
  const [miniAppSubmitting, setMiniAppSubmitting] = useState(false);
  const [miniAppFeedback, setMiniAppFeedback] = useState<string | null>(null);

  const [skillNotice, setSkillNotice] = useState<string | null>(null);

  // GitHub URL + NVIDIA Security Scan state
  const [githubSkillUrl, setGithubSkillUrl] = useState("");
  const [importingSkill, setImportingSkill] = useState(false);
  const [scanResultMap, setScanResultMap] = useState<Record<string, { status: "scanning" | "safe" | "warn" | "error"; label: string }>>({});
  const [importFeedback, setImportFeedback] = useState<{ kind: "ok" | "warn" | "err"; text: string } | null>(null);

  const flashSkillNotice = (msg: string) => {
    setSkillNotice(msg);
    window.setTimeout(() => setSkillNotice((cur) => (cur === msg ? null : cur)), 1800);
  };

  const flashWfNotice = (msg: string) => {
    setWfNotice(msg);
    window.setTimeout(() => setWfNotice((cur) => (cur === msg ? null : cur)), 1800);
  };

  // Live collections
  const allDocs = useMemo<ExtendedDoc[]>(
    () => ((snapshot.docs ?? []) as ExtendedDoc[]).filter((d) => !d.deletedAt),
    [snapshot.docs],
  );

  // Pre-warm QuickLook & image thumbnails quietly in the background (0ms revisit!)
  useEffect(() => {
    if (!allDocs.length || !apiBase) return;
    void prefetchWorkspaceThumbs(allDocs, apiBase);
  }, [allDocs, apiBase]);

  const docById = useMemo(() => {
    const m = new Map<string, ExtendedDoc>();
    for (const d of allDocs) m.set(d.id, d);
    return m;
  }, [allDocs]);
  const childrenByParent = useMemo(() => {
    const m = new Map<string, ExtendedDoc[]>();
    for (const d of allDocs) {
      const pid = d.parentId || "__root__";
      const arr = m.get(pid);
      if (arr) arr.push(d);
      else m.set(pid, [d]);
    }
    for (const arr of m.values()) {
      arr.sort((a, b) => {
        if (a.kind === "folder" && b.kind !== "folder") return -1;
        if (a.kind !== "folder" && b.kind === "folder") return 1;
        return (b.updatedAt ?? 0) - (a.updatedAt ?? 0);
      });
    }
    return m;
  }, [allDocs]);

  const botsList = snapshot.bots ?? [];

  const workflowNets = useMemo<WorkflowNetItem[]>(() => {
    const seen = new Set<string>();
    const merged: WorkflowNetItem[] = [];
    for (const w of [...localAddedWorkflows, ...(snapExt.workflowNets ?? [])]) {
      if (seen.has(w.id) || deletedWorkflowIds[w.id]) continue;
      seen.add(w.id);
      merged.push(workflowEdits[w.id] ? { ...w, ...workflowEdits[w.id]! } : w);
    }
    return merged;
  }, [localAddedWorkflows, snapExt.workflowNets, workflowEdits, deletedWorkflowIds]);

  const allSkills = useMemo<SkillListItem[]>(() => {
    const seen = new Set<string>();
    const merged: SkillListItem[] = [];
    for (const s of [...localAddedSkills, ...(snapExt.skills ?? [])]) {
      if (seen.has(s.id) || deletedSkillIds[s.id]) continue;
      seen.add(s.id);
      merged.push(skillEdits[s.id] ? { ...s, ...skillEdits[s.id]! } : s);
    }
    return merged;
  }, [localAddedSkills, snapExt.skills, skillEdits, deletedSkillIds]);

  const handleSaveSkillEdit = async (skillId: string) => {
    const name = (editSkillName ?? "").trim();
    if (!name) return;
    const description = (editSkillDesc ?? "").trim();
    const contentMd = editSkillContentMd;
    setSkillEdits((prev) => ({
      ...prev,
      [skillId]: { ...prev[skillId], name, description, contentMd },
    }));
    setEditingSkillId(null);
    flashSkillNotice("技能与 SKILL.md 已保存");
    try {
      await fetch(`${apiBase}/api/skills/${encodeURIComponent(skillId)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", ...getAuthHeaders() },
        body: JSON.stringify({ name, description, contentMd }),
      });
    } catch {
      // keep optimistic
    }
  };

  const handleDeleteSkill = async (skillId: string) => {
    setDeletedSkillIds((prev) => ({ ...prev, [skillId]: true }));
    if (editingSkillId === skillId) setEditingSkillId(null);
    flashSkillNotice("已删除技能");
    try {
      await fetch(`${apiBase}/api/skills/${encodeURIComponent(skillId)}`, {
        method: "DELETE",
        headers: getAuthHeaders(),
      });
    } catch {
      // keep optimistic
    }
  };

  const handleScanSkillNvidia = async (skillId: string) => {
    setScanResultMap((prev) => ({ ...prev, [skillId]: { status: "scanning", label: "NVIDIA 扫描中…" } }));
    try {
      const res = await fetch(`${apiBase}/api/skills/${encodeURIComponent(skillId)}/scan`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...getAuthHeaders() },
        body: "{}",
      });
      const json = (await res.json().catch(() => null)) as {
        ok?: boolean;
        scan?: { safe?: boolean; verdict?: string; riskLevel?: string; summary?: string };
        verdict?: string;
        safe?: boolean;
        riskLevel?: string;
        summary?: string;
      } | null;
      const scan: { safe?: boolean; verdict?: string; riskLevel?: string; summary?: string } | null = json?.scan ?? json;
      const isSafe = scan?.safe === true || scan?.verdict === "safe" || scan?.riskLevel === "low" || scan?.riskLevel === "none";
      setScanResultMap((prev) => ({
        ...prev,
        [skillId]: isSafe
          ? { status: "safe", label: "NVIDIA 安全" }
          : { status: "warn", label: scan?.summary ? `注意：${scan.summary.slice(0, 14)}` : "存在风险项" },
      }));
    } catch {
      setScanResultMap((prev) => ({ ...prev, [skillId]: { status: "error", label: "扫描失败" } }));
    }
  };

  const handleImportGithubSkill = async () => {
    const raw = (githubSkillUrl ?? "").trim();
    if (!raw || importingSkill) return;
    setImportingSkill(true);
    setImportFeedback(null);
    try {
      const isUrl = /^https?:\/\//i.test(raw);
      const res = await fetch(`${apiBase}/api/skills/install`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...getAuthHeaders() },
        body: JSON.stringify(isUrl ? { url: raw } : { name: raw, description: "通过手机工作台快速添加" }),
      });
      const json = (await res.json().catch(() => null)) as {
        ok?: boolean;
        error?: string;
        skill?: { id: string; name: string; description?: string };
      } | null;
      if (!res.ok || !json?.ok) {
        setImportFeedback({ kind: "err", text: json?.error || `导入失败 (${res.status})` });
        return;
      }
      const created = json.skill;
      if (created?.id) {
        setLocalAddedSkills((prev) => [
          { id: created.id, name: created.name, description: created.description || "GitHub 导入技能" },
          ...prev.filter((s) => s.id !== created.id),
        ]);
        setGithubSkillUrl("");
        setImportFeedback({ kind: "ok", text: `已导入「${created.name}」，正在触发 NVIDIA 安全扫描…` });
        void handleScanSkillNvidia(created.id);
      } else {
        setGithubSkillUrl("");
        setImportFeedback({ kind: "ok", text: "技能已导入" });
      }
    } catch {
      setImportFeedback({ kind: "err", text: "网络异常，导入失败" });
    } finally {
      setImportingSkill(false);
    }
  };

  // Real Top 3 models from snapshot.models + modelDomainPrefs (NO hardcoded Opus 4.6!)
  const topThreeModels = useMemo(() => {
    const rawModels = (snapshot.models ?? []) as Array<{
      id?: string;
      model?: string;
      displayName?: string;
      connected?: boolean;
      aaIntelligence?: number;
    }>;
    const prefs = (snapshot as AppBootstrapSnapshot & { modelDomainPrefs?: { customOrder?: Record<string, string[]> } })
      .modelDomainPrefs;
    const customOrder = prefs?.customOrder?.overall ?? [];
    const orderIdx = new Map<string, number>();
    customOrder.forEach((k, i) => orderIdx.set(k, i));

    const sorted = [...rawModels].sort((a, b) => {
      const ia = a.model && orderIdx.has(a.model) ? orderIdx.get(a.model)! : Number.MAX_SAFE_INTEGER;
      const ib = b.model && orderIdx.has(b.model) ? orderIdx.get(b.model)! : Number.MAX_SAFE_INTEGER;
      if (ia !== ib) return ia - ib;
      if (Boolean(a.connected) !== Boolean(b.connected)) return a.connected ? -1 : 1;
      return (b.aaIntelligence ?? 0) - (a.aaIntelligence ?? 0);
    });

    const tierLabels = ["T1", "T1", "T2"];
    return sorted.slice(0, 3).map((m, idx) => ({
      rank: String(idx + 1),
      name: (m.displayName || m.model || "模型").replace(/\s*\((?:Max|Xhigh|High|Medium|Low)\)\s*$/i, ""),
      tier: tierLabels[idx] ?? "T2",
    }));
  }, [snapshot]);
  const mcpServers = useMemo<McpServerListItem[]>(() => {
    const seen = new Set<string>();
    const merged: McpServerListItem[] = [];
    for (const m of [...localAddedMcp, ...(snapExt.mcpServers ?? [])]) {
      if (seen.has(m.id) || deletedMcpIds[m.id]) continue;
      seen.add(m.id);
      merged.push(mcpEdits[m.id] ? { ...m, ...mcpEdits[m.id]! } : m);
    }
    return merged;
  }, [localAddedMcp, snapExt.mcpServers, mcpEdits, deletedMcpIds]);

  const miniApps = useMemo<MiniAppListItem[]>(() => {
    const seen = new Set<string>();
    const merged: MiniAppListItem[] = [];
    for (const a of [...localAddedMiniApps, ...((snapshot.miniApps ?? []) as MiniAppListItem[])]) {
      if (seen.has(a.id) || deletedMiniAppIds[a.id]) continue;
      seen.add(a.id);
      merged.push(miniAppEdits[a.id] ? { ...a, ...miniAppEdits[a.id]! } : a);
    }
    return merged;
  }, [localAddedMiniApps, snapshot.miniApps, miniAppEdits, deletedMiniAppIds]);

  const recentDocs = useMemo(() => {
    return allDocs
      .filter((d) => d.kind !== "folder")
      .sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))
      .slice(0, 4);
  }, [allDocs]);

  // Bot Activity data for the new Mobile Files Center
  const botActivity = useMemo(() => {
    const bots = snapshot.bots ?? [];
    const luna = bots.find((b) => b.name.toLowerCase() === "luna") ?? bots[0] ?? null;
    const latestFile = recentDocs[0] ?? null;
    const rootFolders = (childrenByParent.get("__root__") ?? []).filter((d) => d.kind === "folder");
    const reviewFolder =
      rootFolders.find((f) => (childrenByParent.get(f.id)?.length ?? 0) >= 7) ?? rootFolders[0] ?? null;
    return {
      luna,
      latestFile,
      reviewFolder,
      reviewCount: reviewFolder ? childrenByParent.get(reviewFolder.id)?.length ?? 0 : 0,
      totalFiles: allDocs.filter((d) => d.kind !== "folder").length,
      totalFolders: allDocs.filter((d) => d.kind === "folder").length,
    };
  }, [snapshot.bots, recentDocs, childrenByParent, allDocs]);

  const visibleFiles = useMemo(() => {
    const q = (fileSearch ?? "").trim().toLowerCase();
    // When filtering by specific file type at root (PDF / 文档 / 表格 / 画布 / 图片), search across all docs so nested PDFs are immediately surfaced!
    const useFlatPool = Boolean(q) || (!currentFolderId && fileScope !== "all" && fileScope !== "folder");
    let pool = useFlatPool
      ? allDocs
      : currentFolderId
        ? childrenByParent.get(currentFolderId) ?? []
        : childrenByParent.get("__root__") ?? [];
    if (q) {
      pool = pool.filter((d) => `${d.title} ${d.fileName || ""}`.toLowerCase().includes(q));
    }
    if (fileScope === "folder") pool = pool.filter((d) => d.kind === "folder");
    else if (fileScope === "pdf") pool = pool.filter((d) => d.kind === "pdf" || /\.pdf$/i.test(d.fileName || d.title || ""));
    else if (fileScope === "doc") pool = pool.filter((d) => d.kind === "doc" || d.kind === "code" || d.kind === "slide");
    else if (fileScope === "sheet") pool = pool.filter((d) => d.kind === "sheet");
    else if (fileScope === "canvas") pool = pool.filter((d) => d.kind === "design" || d.kind === "board");
    else if (fileScope === "image") pool = pool.filter((d) => isImageDoc(d));
    return pool;
  }, [allDocs, childrenByParent, currentFolderId, fileScope, fileSearch]);

  const fileBreadcrumbs = useMemo(() => {
    const trail: ExtendedDoc[] = [];
    let cur = currentFolderId ? docById.get(currentFolderId) : undefined;
    let guard = 0;
    while (cur && guard++ < 8) {
      trail.unshift(cur);
      cur = cur.parentId ? docById.get(cur.parentId) : undefined;
    }
    return trail;
  }, [currentFolderId, docById]);

  // --- Workflows CRUD & Run Handlers ---
  const openCreateWorkflow = () => {
    const defaultBotId = botsList[0]?.id ?? "";
    setWfEditingId(null);
    setWfDraftName("");
    setWfDraftDesc("");
    setWfDraftSteps([
      { id: `step_${Date.now()}_1`, title: "分析需求并拆解方案", botId: defaultBotId, instruction: "" },
    ]);
    setWfEditorOpen(true);
  };

  const openEditWorkflow = (net: WorkflowNetItem) => {
    const defaultBotId = botsList[0]?.id ?? "";
    const existingSteps: WorkflowDraftStep[] = (net.nodes ?? [])
      .filter((n) => n.type !== "trigger")
      .map((n, idx) => ({
        id: n.id || `step_${idx + 1}`,
        title: n.label || `步骤 ${idx + 1}`,
        botId: typeof n.config?.botId === "string" ? n.config.botId : defaultBotId,
        instruction: typeof n.config?.instruction === "string" ? n.config.instruction : "",
      }));
    setWfEditingId(net.id);
    setWfDraftName(net.name);
    setWfDraftDesc(net.description ?? "");
    setWfDraftSteps(
      existingSteps.length > 0
        ? existingSteps
        : [{ id: `step_${Date.now()}_1`, title: "执行任务", botId: defaultBotId, instruction: "" }],
    );
    setWfEditorOpen(true);
  };

  const handleSaveWorkflow = async () => {
    const name = (wfDraftName ?? "").trim();
    if (!name || wfSaving) return;
    setWfSaving(true);
    const desc = (wfDraftDesc ?? "").trim();
    const validSteps = wfDraftSteps
      .map((st, idx) => ({ ...st, title: (st.title ?? "").trim() || `步骤 ${idx + 1}` }))
      .filter((st) => st.title.length > 0);
    const nodes: WorkflowNetNodeItem[] = [
      { id: "n_trigger", type: "trigger", label: "手动启动", x: 60, y: 140, config: { triggerKind: "manual" } },
      ...validSteps.map((st, idx) => {
        const bot = botsList.find((b) => b.id === st.botId);
        const instruction = (st.instruction ?? "").trim();
        return {
          id: st.id || `n_step_${idx + 1}`,
          type: "agent",
          label: st.title,
          x: 60 + (idx + 1) * 240,
          y: 140,
          config: {
            ...(st.botId ? { botId: st.botId } : {}),
            ...(bot ? { botName: bot.name } : {}),
            ...(instruction ? { instruction } : {}),
          },
        };
      }),
    ];
    const edges = nodes.slice(0, -1).map((n, idx) => ({
      id: `e_${idx}`,
      source: n.id,
      target: nodes[idx + 1]!.id,
    }));

    try {
      if (wfEditingId) {
        setWorkflowEdits((prev) => ({
          ...prev,
          [wfEditingId]: { name, description: desc || undefined, nodes, edges },
        }));
        const res = await fetch(`${apiBase}/api/workflow-nets/${encodeURIComponent(wfEditingId)}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json", ...getAuthHeaders() },
          body: JSON.stringify({ name, description: desc, nodes, edges }),
        });
        const data = (await res.json().catch(() => null)) as { ok?: boolean; net?: WorkflowNetItem } | null;
        if (data?.net) {
          setWorkflowEdits((prev) => ({ ...prev, [wfEditingId]: data.net! }));
        }
        flashWfNotice("工作流已更新");
      } else {
        const res = await fetch(`${apiBase}/api/workflow-nets`, {
          method: "POST",
          headers: { "Content-Type": "application/json", ...getAuthHeaders() },
          body: JSON.stringify({ name, description: desc, enabled: true, nodes, edges }),
        });
        const data = (await res.json().catch(() => null)) as { ok?: boolean; net?: WorkflowNetItem } | null;
        const created: WorkflowNetItem = data?.net ?? {
          id: `wfnet_local_${Date.now()}`,
          name,
          description: desc || undefined,
          enabled: true,
          nodes,
          edges,
        };
        setLocalAddedWorkflows((prev) => [created, ...prev.filter((w) => w.id !== created.id)]);
        flashWfNotice("已新建工作流");
      }
      setWfEditorOpen(false);
    } catch {
      flashWfNotice("已本地暂存（离线）");
      setWfEditorOpen(false);
    } finally {
      setWfSaving(false);
    }
  };

  const handleToggleWorkflowEnabled = async (net: WorkflowNetItem) => {
    const nextEnabled = net.enabled === false;
    setWorkflowEdits((prev) => ({ ...prev, [net.id]: { ...prev[net.id], enabled: nextEnabled } }));
    flashWfNotice(nextEnabled ? `已启用「${net.name}」` : `已停用「${net.name}」`);
    try {
      await fetch(`${apiBase}/api/workflow-nets/${encodeURIComponent(net.id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", ...getAuthHeaders() },
        body: JSON.stringify({ enabled: nextEnabled }),
      });
    } catch {
      // keep optimistic
    }
  };

  const handleDeleteWorkflow = async (net: WorkflowNetItem) => {
    if (net.builtIn) {
      flashWfNotice("内置工作流模板不可删除");
      return;
    }
    setDeletedWorkflowIds((prev) => ({ ...prev, [net.id]: true }));
    flashWfNotice("已删除工作流");
    try {
      await fetch(`${apiBase}/api/workflow-nets/${encodeURIComponent(net.id)}`, {
        method: "DELETE",
        headers: getAuthHeaders(),
      });
    } catch {
      // keep optimistic
    }
  };

  const handleRunWorkflowNow = async (net: WorkflowNetItem) => {
    setWfRunStatusMap((prev) => ({ ...prev, [net.id]: { status: "running", text: "启动中…" } }));
    try {
      const res = await fetch(`${apiBase}/api/workflow-nets/${encodeURIComponent(net.id)}/run`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...getAuthHeaders() },
        body: JSON.stringify({ async: true, requesterName: snapshot.me.name }),
      });
      const json = (await res.json().catch(() => null)) as { ok?: boolean; error?: string; run?: { id?: string } } | null;
      if (res.ok && json?.ok !== false) {
        setWfRunStatusMap((prev) => ({ ...prev, [net.id]: { status: "ok", text: "已启动运行" } }));
        flashWfNotice(`已触发「${net.name}」`);
        window.setTimeout(() => {
          setWfRunStatusMap((prev) => {
            const cur = prev[net.id];
            if (!cur || cur.status !== "ok") return prev;
            const copy = { ...prev };
            delete copy[net.id];
            return copy;
          });
        }, 3000);
      } else {
        setWfRunStatusMap((prev) => ({
          ...prev,
          [net.id]: { status: "err", text: json?.error?.slice(0, 18) || "运行失败" },
        }));
      }
    } catch {
      setWfRunStatusMap((prev) => ({ ...prev, [net.id]: { status: "err", text: "网络异常" } }));
    }
  };

  // --- Skills Enable/Disable, Bot Mount & SKILL.md Editing ---
  const getBotSkillIds = (botId: string): string[] => {
    if (botSkillIdsOverride[botId]) return botSkillIdsOverride[botId]!;
    const bot = botsList.find((b) => b.id === botId);
    return Array.isArray(bot?.skillIds) ? bot.skillIds : [];
  };

  const handleToggleSkillInstalled = async (skill: SkillListItem) => {
    const nextInstalled = skill.installed === false;
    setSkillEdits((prev) => ({ ...prev, [skill.id]: { ...prev[skill.id], installed: nextInstalled } }));
    flashSkillNotice(nextInstalled ? `已启用「${skill.name}」` : `已停用「${skill.name}」`);
    try {
      await fetch(`${apiBase}/api/skills/${encodeURIComponent(skill.id)}/install`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...getAuthHeaders() },
        body: JSON.stringify({ installed: nextInstalled }),
      });
    } catch {
      // keep optimistic
    }
  };

  const handleToggleSkillBotMount = async (skillId: string, botId: string) => {
    const currentIds = getBotSkillIds(botId);
    const has = currentIds.includes(skillId);
    const nextIds = has ? currentIds.filter((id) => id !== skillId) : [...currentIds, skillId];
    setBotSkillIdsOverride((prev) => ({ ...prev, [botId]: nextIds }));
    const botName = botsList.find((b) => b.id === botId)?.name || "Bot";
    flashSkillNotice(has ? `已从 ${botName} 卸载` : `已挂载到 ${botName}`);
    try {
      await fetch(`${apiBase}/api/bots/${encodeURIComponent(botId)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", ...getAuthHeaders() },
        body: JSON.stringify({ skillIds: nextIds }),
      });
    } catch {
      // keep optimistic
    }
  };

  const openSkillEditor = (s: SkillListItem) => {
    setEditingSkillId(s.id);
    setEditSkillName(s.name);
    setEditSkillDesc(s.description ?? "");
    setEditSkillContentMd(s.contentMd ?? "");
    if (!s.contentMd) {
      setLoadingSkillMd(true);
      void fetch(`${apiBase}/api/skills/${encodeURIComponent(s.id)}`, { headers: getAuthHeaders() })
        .then((r) => (r.ok ? r.json() : null))
        .then((data) => {
          if (data && typeof data.contentMd === "string") {
            setEditSkillContentMd(data.contentMd);
          }
        })
        .catch(() => {})
        .finally(() => setLoadingSkillMd(false));
    }
  };

  // --- MCP Servers CRUD Handlers ---
  const handleCreateMcpServer = async () => {
    if (mcpSubmitting) return;
    const name = (mcpDraftName ?? "").trim();
    const commandOrUrl = (mcpDraftCommandOrUrl ?? "").trim();
    if (!name || !commandOrUrl) {
      setMcpFeedback("请填写服务名称与 URL 或启动命令");
      return;
    }
    setMcpSubmitting(true);
    setMcpFeedback(null);
    const inferredTransport: "http" | "stdio" =
      mcpDraftTransport === "stdio" && !/^https?:\/\//i.test(commandOrUrl) ? "stdio" : /^https?:\/\//i.test(commandOrUrl) ? "http" : mcpDraftTransport;
    try {
      const res = await fetch(`${apiBase}/api/mcp-servers`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...getAuthHeaders() },
        body: JSON.stringify({ name, transport: inferredTransport, commandOrUrl, enabled: true }),
      });
      const json = (await res.json().catch(() => null)) as { ok?: boolean; mcpServer?: McpServerListItem; error?: string } | null;
      if (res.ok && json?.ok !== false) {
        const created: McpServerListItem = json?.mcpServer ?? {
          id: `mcp_local_${Date.now()}`,
          name,
          transport: inferredTransport,
          commandOrUrl,
          enabled: true,
          toolCount: 0,
        };
        setLocalAddedMcp((prev) => [created, ...prev.filter((m) => m.id !== created.id)]);
        setMcpModalOpen(false);
        setMcpDraftName("");
        setMcpDraftCommandOrUrl("");
      } else {
        setMcpFeedback(json?.error || "添加 MCP 失败");
      }
    } catch {
      setMcpFeedback("网络异常，添加失败");
    } finally {
      setMcpSubmitting(false);
    }
  };

  const handleToggleMcpServer = async (srv: McpServerListItem) => {
    const nextEnabled = srv.enabled === false;
    setMcpEdits((prev) => ({ ...prev, [srv.id]: { ...prev[srv.id], enabled: nextEnabled } }));
    try {
      await fetch(`${apiBase}/api/mcp-servers/${encodeURIComponent(srv.id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", ...getAuthHeaders() },
        body: JSON.stringify({ enabled: nextEnabled }),
      });
    } catch {
      // keep optimistic
    }
  };

  const handleDeleteMcpServer = async (serverId: string) => {
    setDeletedMcpIds((prev) => ({ ...prev, [serverId]: true }));
    if (expandedMcpId === serverId) setExpandedMcpId(null);
    try {
      await fetch(`${apiBase}/api/mcp-servers/${encodeURIComponent(serverId)}`, {
        method: "DELETE",
        headers: getAuthHeaders(),
      });
    } catch {
      // keep optimistic
    }
  };

  // --- MiniApps CRUD & Editor Handlers ---
  const openCreateMiniAppSheet = () => {
    setEditingMiniAppId(null);
    setMiniAppDraftName("");
    setMiniAppDraftUrl("");
    setMiniAppDraftDesc("");
    setMiniAppDraftAutomations([]);
    setMiniAppFeedback(null);
    setMiniAppModalOpen(true);
  };

  const openEditMiniAppSheet = (app: MiniAppListItem) => {
    setEditingMiniAppId(app.id);
    setMiniAppDraftName(app.name || "");
    setMiniAppDraftUrl(app.url || "");
    setMiniAppDraftDesc(app.description || "");
    setMiniAppDraftAutomations(Array.isArray(app.automations) ? app.automations.map((au) => ({ ...au })) : []);
    setMiniAppFeedback(null);
    setMiniAppModalOpen(true);
  };

  const handleSaveMiniApp = async () => {
    if (miniAppSubmitting) return;
    const name = (miniAppDraftName ?? "").trim();
    const rawUrl = (miniAppDraftUrl ?? "").trim();
    if (!name) {
      setMiniAppFeedback("请填写小程序名称");
      return;
    }
    if (!editingMiniAppId && !rawUrl) {
      setMiniAppFeedback("请填写小程序访问地址");
      return;
    }
    const url = rawUrl ? (/^https?:\/\//i.test(rawUrl) || rawUrl.startsWith("/") ? rawUrl : `https://${rawUrl}`) : undefined;
    const description = (miniAppDraftDesc ?? "").trim();
    setMiniAppSubmitting(true);
    setMiniAppFeedback(null);

    try {
      if (editingMiniAppId) {
        const patchPayload: Record<string, unknown> = {
          name,
          description,
          ...(url !== undefined ? { url } : {}),
          ...(miniAppDraftAutomations.length > 0 ? { automations: miniAppDraftAutomations } : {}),
        };
        const res = await fetch(`${apiBase}/api/mini-apps/${encodeURIComponent(editingMiniAppId)}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json", ...getAuthHeaders() },
          body: JSON.stringify(patchPayload),
        });
        const json = (await res.json().catch(() => null)) as { ok?: boolean; miniApp?: MiniAppListItem; error?: string } | null;
        if (res.ok && json?.ok !== false) {
          setMiniAppEdits((prev) => ({
            ...prev,
            [editingMiniAppId]: {
              ...prev[editingMiniAppId],
              name,
              description,
              ...(url !== undefined ? { url } : {}),
              ...(miniAppDraftAutomations.length > 0 ? { automations: miniAppDraftAutomations } : {}),
              ...(json?.miniApp ?? {}),
            },
          }));
          setMiniAppModalOpen(false);
          setEditingMiniAppId(null);
        } else {
          setMiniAppFeedback(json?.error || "保存小程序失败");
        }
      } else {
        const res = await fetch(`${apiBase}/api/mini-apps`, {
          method: "POST",
          headers: { "Content-Type": "application/json", ...getAuthHeaders() },
          body: JSON.stringify({ name, kind: "url", url, description }),
        });
        const json = (await res.json().catch(() => null)) as { ok?: boolean; miniApp?: MiniAppListItem; error?: string } | null;
        if (res.ok && json?.ok !== false) {
          const created: MiniAppListItem = json?.miniApp ?? {
            id: `app_local_${Date.now()}`,
            name,
            kind: "url",
            url,
            description,
            sessionSignedIn: true,
          };
          setLocalAddedMiniApps((prev) => [created, ...prev.filter((a) => a.id !== created.id)]);
          setMiniAppModalOpen(false);
          setMiniAppDraftName("");
          setMiniAppDraftUrl("");
          setMiniAppDraftDesc("");
        } else {
          setMiniAppFeedback(json?.error || "添加小程序失败");
        }
      }
    } catch {
      setMiniAppFeedback("网络异常，操作失败");
    } finally {
      setMiniAppSubmitting(false);
    }
  };

  const handleDeleteMiniApp = async (appId: string) => {
    setDeletedMiniAppIds((prev) => ({ ...prev, [appId]: true }));
    if (editingMiniAppId === appId) {
      setMiniAppModalOpen(false);
      setEditingMiniAppId(null);
    }
    try {
      await fetch(`${apiBase}/api/mini-apps/${encodeURIComponent(appId)}`, {
        method: "DELETE",
        headers: getAuthHeaders(),
      });
    } catch {
      // keep optimistic
    }
  };

  /* ------------------------------------------------------------------------ */
  /* Clean Dedicated Sub-View Wrapper (No Duplicate 3pace Logo!)              */
  /* ------------------------------------------------------------------------ */

  const renderDedicatedSubView = (
    title: string,
    body: React.ReactNode,
    rightSlot?: React.ReactNode,
  ) => (
    <SwipeBackScreen onBack={() => setSubView(null)}>
      <div
        style={{
          position: "fixed",
          inset: 0,
          zIndex: 60,
          background: "#FFFFFF",
          color: "#18181B",
          display: "flex",
          flexDirection: "column",
        }}
      >
        <div
          className="tp-safe-top"
          style={{
            background: "#FFFFFF",
            borderBottom: "0.5px solid rgba(15,23,42,0.08)",
            flexShrink: 0,
          }}
        >
          <div
            style={{
              height: 48,
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              padding: "0 14px",
            }}
          >
            <button
              type="button"
              onClick={() => setSubView(null)}
              className="tp-tap"
              style={{
                height: 30,
                padding: "0 10px",
                borderRadius: 999,
                border: "none",
                background: "#F4F4F5",
                color: "#18181B",
                fontSize: 12,
                fontWeight: 550,
                display: "inline-flex",
                alignItems: "center",
                gap: 4,
              }}
            >
              <ArrowLeft size={13.5} />
              <span>工作台</span>
            </button>
            <span style={{ fontSize: 14.5, fontWeight: 650 }}>{title}</span>
            <div style={{ minWidth: 64, display: "flex", justifyContent: "flex-end" }}>
              {rightSlot ?? null}
            </div>
          </div>
        </div>
        <div style={{ flex: 1, overflowY: "auto", padding: "14px 16px calc(32px + max(var(--tp-safe-bottom, 0px), env(safe-area-inset-bottom, 0px)))" }}>
          {body}
        </div>
      </div>
    </SwipeBackScreen>
  );

  /* ------------------------------------------------------------------------ */
  /* Main Workspace Home (Asymmetric 1 -> 2 -> 3 Editorial Architecture)      */
  /* ------------------------------------------------------------------------ */

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100%", background: "#FFFFFF", color: "#18181B" }}>
      <MobileRootHeader
        title="工作台"
        userName={snapshot.me.name}
        connectionState={connectionState}
        onPressAvatar={onOpenMe}
      />

      <div
        style={{
          flex: 1,
          overflowY: "auto",
          padding: `12px 16px ${TAB_SCROLL_PAD}`,
          display: "flex",
          flexDirection: "column",
          gap: 24,
        }}
      >
        <div style={{ display: "flex", flexDirection: "column", gap: 11 }}>
          {/* ROW 1: Editorial Duo — Model Lab & Workflows (132px tall, layered micro-graphics) */}
          <div style={{ display: "grid", gridTemplateColumns: "1.14fr 1fr", gap: 11 }}>
            {/* Card 1: Model Lab — Obsidian Gradient + Frosted Tiered Leaderboard Micro-UI */}
            <button
              type="button"
              onClick={() => setSubView("model_lab")}
              className="tp-tap"
              style={{
                position: "relative",
                overflow: "hidden",
                border: "none",
                borderRadius: 22,
                padding: "15px 15px 14px",
                background: "linear-gradient(145deg, #22232A 0%, #111216 100%)",
                color: "#FFFFFF",
                display: "flex",
                flexDirection: "column",
                alignItems: "stretch",
                justifyContent: "space-between",
                textAlign: "left",
                height: 132,
                boxShadow: "0 12px 26px -12px rgba(15,23,42,0.38)",
                cursor: "pointer",
              }}
            >
              {/* Layered translucent ranking cards micro-graphic */}
              <div
                style={{
                  pointerEvents: "none",
                  position: "absolute",
                  top: 8,
                  right: -8,
                  width: 96,
                  height: 82,
                }}
              >
                <div
                  style={{
                    position: "absolute",
                    top: 12,
                    right: 26,
                    width: 58,
                    height: 60,
                    borderRadius: 11,
                    background: "rgba(255,255,255,0.06)",
                    border: "0.5px solid rgba(255,255,255,0.1)",
                    transform: "rotate(-9deg)",
                  }}
                />
                <div
                  style={{
                    position: "absolute",
                    top: 4,
                    right: 12,
                    width: 66,
                    height: 68,
                    borderRadius: 12,
                    background: "rgba(255,255,255,0.12)",
                    border: "0.5px solid rgba(255,255,255,0.18)",
                    backdropFilter: "blur(8px)",
                    padding: "9px 8px",
                    transform: "rotate(4deg)",
                    display: "flex",
                    flexDirection: "column",
                    justifyContent: "space-between",
                  }}
                >
                  <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
                    <span style={{ width: 6, height: 6, borderRadius: 99, background: "#FFFFFF" }} />
                    <span style={{ height: 3.5, flex: 1, borderRadius: 99, background: "rgba(255,255,255,0.82)" }} />
                  </div>
                  <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
                    <span style={{ width: 5, height: 5, borderRadius: 99, background: "rgba(255,255,255,0.45)" }} />
                    <span style={{ height: 3, width: "74%", borderRadius: 99, background: "rgba(255,255,255,0.36)" }} />
                  </div>
                  <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
                    <span style={{ width: 5, height: 5, borderRadius: 99, background: "rgba(255,255,255,0.28)" }} />
                    <span style={{ height: 3, width: "54%", borderRadius: 99, background: "rgba(255,255,255,0.22)" }} />
                  </div>
                  <div style={{ display: "flex", gap: 3, marginTop: 2 }}>
                    <span style={{ height: 9, flex: 1, borderRadius: 4, background: "rgba(255,255,255,0.18)" }} />
                    <span style={{ height: 9, flex: 1, borderRadius: 4, background: "rgba(255,255,255,0.09)" }} />
                  </div>
                </div>
              </div>

              <span
                style={{
                  position: "relative",
                  zIndex: 2,
                  fontSize: 9.5,
                  fontWeight: 650,
                  letterSpacing: "0.14em",
                  color: "rgba(255,255,255,0.45)",
                }}
              >
                MODEL LAB
              </span>

              <div style={{ position: "relative", zIndex: 2 }}>
                <div style={{ fontSize: 17.5, fontWeight: 650, color: "#FFFFFF", letterSpacing: "-0.025em" }}>
                  模型实验室
                </div>
                <div style={{ marginTop: 5, display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
                  <span style={{ fontSize: 11.5, fontWeight: 500, color: "rgba(255,255,255,0.72)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    #1 {(topThreeModels[0]?.name) || "Claude Fable 5.2"}
                  </span>
                  <span style={{ fontSize: 9.5, fontWeight: 700, padding: "2px 6px", borderRadius: 6, background: "rgba(255,255,255,0.14)", color: "#FFFFFF", flexShrink: 0 }}>
                    T1–T4
                  </span>
                </div>
              </div>
            </button>

            {/* Card 2: Workflows — Alabaster Dot-Grid + Bezier Node Flow Micro-Graphic */}
            <button
              type="button"
              onClick={() => setSubView("workflows")}
              className="tp-tap"
              style={{
                position: "relative",
                overflow: "hidden",
                border: "none",
                borderRadius: 22,
                padding: "15px 15px 14px",
                background: "linear-gradient(155deg, #FFFFFF 0%, #F3F4F6 100%)",
                boxShadow: "0 8px 20px -12px rgba(15,23,42,0.12), inset 0 0 0 0.5px rgba(15,23,42,0.08)",
                display: "flex",
                flexDirection: "column",
                alignItems: "stretch",
                justifyContent: "space-between",
                textAlign: "left",
                height: 132,
                cursor: "pointer",
              }}
            >
              {/* Subtle dot-grid + 3-node bezier flow SVG */}
              <div
                style={{
                  pointerEvents: "none",
                  position: "absolute",
                  inset: 0,
                  backgroundImage: "radial-gradient(rgba(24,24,27,0.065) 1px, transparent 1px)",
                  backgroundSize: "11px 11px",
                  opacity: 0.7,
                }}
              />
              <svg
                viewBox="0 0 110 74"
                style={{
                  pointerEvents: "none",
                  position: "absolute",
                  top: 8,
                  right: 6,
                  width: 96,
                  height: 64,
                }}
              >
                <path
                  d="M16 44 C 36 44, 38 18, 58 18 C 76 18, 78 40, 96 40"
                  fill="none"
                  stroke="#18181B"
                  strokeOpacity="0.22"
                  strokeWidth="1.5"
                  strokeDasharray="3 3"
                />
                <rect x="6" y="34" width="22" height="20" rx="6" fill="#FFFFFF" stroke="#18181B" strokeOpacity="0.14" />
                <circle cx="17" cy="44" r="3" fill="#18181B" />
                <rect x="46" y="8" width="24" height="20" rx="6" fill="#18181B" />
                <circle cx="58" cy="18" r="3" fill="#FFFFFF" />
                <rect x="82" y="30" width="22" height="20" rx="6" fill="#FFFFFF" stroke="#18181B" strokeOpacity="0.14" />
                <circle cx="93" cy="40" r="3" fill="#71717A" />
              </svg>

              <span
                style={{
                  position: "relative",
                  zIndex: 2,
                  fontSize: 9.5,
                  fontWeight: 650,
                  letterSpacing: "0.14em",
                  color: "#A1A1AA",
                }}
              >
                WORKFLOW
              </span>

              <div style={{ position: "relative", zIndex: 2 }}>
                <div style={{ fontSize: 17.5, fontWeight: 650, color: "#18181B", letterSpacing: "-0.025em" }}>
                  工作流
                </div>
                <div style={{ marginTop: 5, display: "flex", alignItems: "center", justifyContent: "space-between", gap: 4 }}>
                  <span className="tp-tabular" style={{ fontSize: 11.5, color: "#71717A", fontWeight: 500 }}>
                    {workflowNets.length} 条自动链路
                  </span>
                  <ChevronRight size={13} style={{ color: "#A1A1AA" }} />
                </div>
              </div>
            </button>
          </div>

          {/* ROW 2: Three Refined Porcelain / Monochrome Editorial Cards */}
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 10 }}>
            {/* Card 3: Skills */}
            <button
              type="button"
              onClick={() => setSubView("skills")}
              className="tp-tap"
              style={{
                position: "relative",
                overflow: "hidden",
                height: 106,
                padding: "13px 12px 12px",
                borderRadius: 19,
                border: "none",
                background: "linear-gradient(155deg, #FFFFFF 0%, #F5F6F8 100%)",
                boxShadow: "0 4px 16px -10px rgba(15,23,42,0.12), inset 0 0 0 0.5px rgba(15,23,42,0.08)",
                display: "flex",
                flexDirection: "column",
                alignItems: "stretch",
                justifyContent: "space-between",
                textAlign: "left",
                cursor: "pointer",
              }}
            >
              {/* Layered stacked SKILL.md architectural micro-graphic */}
              <div style={{ pointerEvents: "none", position: "absolute", top: 9, right: 8, width: 38, height: 38 }}>
                <div style={{ position: "absolute", top: 6, right: 11, width: 22, height: 26, borderRadius: 6, background: "#F4F4F5", border: "0.5px solid #D4D4D8", transform: "rotate(-10deg)" }} />
                <div style={{ position: "absolute", top: 3, right: 5, width: 22, height: 26, borderRadius: 6, background: "#FAFAFA", border: "0.5px solid #D4D4D8", transform: "rotate(-2deg)" }} />
                <div style={{ position: "absolute", top: 1, right: 0, width: 23, height: 27, borderRadius: 6, background: "#FFFFFF", border: "0.5px solid #D4D4D8", boxShadow: "0 2px 6px rgba(15,23,42,0.06)", transform: "rotate(5deg)", padding: "5px 4px", display: "flex", flexDirection: "column", gap: 2.5 }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 2 }}>
                    <span style={{ width: 3.5, height: 3.5, borderRadius: 99, background: "#18181B" }} />
                    <span style={{ height: 2, width: 9, borderRadius: 99, background: "#18181B" }} />
                  </div>
                  <span style={{ height: 1.8, width: 13, borderRadius: 99, background: "#D4D4D8" }} />
                  <span style={{ height: 1.8, width: 9, borderRadius: 99, background: "#E4E4E7" }} />
                  <span style={{ height: 4, width: "100%", borderRadius: 2.5, background: "#F4F4F5", marginTop: "auto" }} />
                </div>
              </div>
              <div style={{ position: "relative", zIndex: 2, display: "flex", alignItems: "center" }}>
                <span
                  className="tp-tabular"
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 4,
                    fontSize: 9.5,
                    fontWeight: 600,
                    color: "#71717A",
                    background: "#F4F4F5",
                    border: "0.5px solid rgba(15,23,42,0.06)",
                    padding: "2px 6.5px",
                    borderRadius: 999,
                  }}
                >
                  <span style={{ width: 4, height: 4, borderRadius: 99, background: "#18181B" }} />
                  {allSkills.filter((s) => s.installed !== false).length} 启用
                </span>
              </div>
              <div style={{ position: "relative", zIndex: 2 }}>
                <div style={{ fontSize: 14.5, fontWeight: 680, color: "#18181B", letterSpacing: "-0.025em", lineHeight: 1.2 }}>
                  技能
                </div>
                <div style={{ fontSize: 10, color: "#71717A", marginTop: 3, letterSpacing: "-0.01em" }}>
                  技能工具箱
                </div>
              </div>
            </button>

            {/* Card 4: MCP & Native Mail */}
            <button
              type="button"
              onClick={() => setSubView("mcp")}
              className="tp-tap"
              style={{
                position: "relative",
                overflow: "hidden",
                height: 106,
                padding: "13px 12px 12px",
                borderRadius: 19,
                border: "none",
                background: "linear-gradient(155deg, #FFFFFF 0%, #F5F6F8 100%)",
                boxShadow: "0 4px 16px -10px rgba(15,23,42,0.12), inset 0 0 0 0.5px rgba(15,23,42,0.08)",
                display: "flex",
                flexDirection: "column",
                alignItems: "stretch",
                justifyContent: "space-between",
                textAlign: "left",
                cursor: "pointer",
              }}
            >
              {/* Layered protocol hub architectural SVG micro-graphic */}
              <svg
                viewBox="0 0 46 38"
                style={{ pointerEvents: "none", position: "absolute", top: 9, right: 7, width: 40, height: 34 }}
              >
                <line x1="12" y1="19" x2="34" y2="19" stroke="#D4D4D8" strokeWidth="1.2" strokeDasharray="2 2" />
                <circle cx="13" cy="19" r="8.5" fill="#FFFFFF" stroke="#D4D4D8" strokeWidth="1.1" />
                <circle cx="31" cy="19" r="8.5" fill="#F4F4F5" stroke="#D4D4D8" strokeWidth="1.1" />
                <rect x="18" y="13.5" width="8" height="11" rx="3" fill="#18181B" />
                <circle cx="22" cy="19" r="1.8" fill="#FFFFFF" />
              </svg>
              <div style={{ position: "relative", zIndex: 2, display: "flex", alignItems: "center" }}>
                <span
                  className="tp-tabular"
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 4,
                    fontSize: 9.5,
                    fontWeight: 600,
                    color: "#71717A",
                    background: "#F4F4F5",
                    border: "0.5px solid rgba(15,23,42,0.06)",
                    padding: "2px 6.5px",
                    borderRadius: 999,
                  }}
                >
                  <span style={{ width: 4, height: 4, borderRadius: 99, background: "#18181B" }} />
                  {mcpServers.filter((m) => m.enabled !== false).length || mcpServers.length || 2} 在线
                </span>
              </div>
              <div style={{ position: "relative", zIndex: 2 }}>
                <div style={{ fontSize: 14.5, fontWeight: 680, color: "#18181B", letterSpacing: "-0.025em", lineHeight: 1.2 }}>
                  MCP
                </div>
                <div style={{ fontSize: 10, color: "#71717A", marginTop: 3, letterSpacing: "-0.01em" }}>
                  应用与工具直连
                </div>
              </div>
            </button>

            {/* Card 5: MiniApps */}
            <button
              type="button"
              onClick={() => setSubView("miniapps")}
              className="tp-tap"
              style={{
                position: "relative",
                overflow: "hidden",
                height: 106,
                padding: "13px 12px 12px",
                borderRadius: 19,
                border: "none",
                background: "linear-gradient(155deg, #FFFFFF 0%, #F5F6F8 100%)",
                boxShadow: "0 4px 16px -10px rgba(15,23,42,0.12), inset 0 0 0 0.5px rgba(15,23,42,0.08)",
                display: "flex",
                flexDirection: "column",
                alignItems: "stretch",
                justifyContent: "space-between",
                textAlign: "left",
                cursor: "pointer",
              }}
            >
              {/* Layered 2x2 Architectural App Dock micro-graphic */}
              <div
                style={{
                  pointerEvents: "none",
                  position: "absolute",
                  top: 9,
                  right: 8,
                  padding: 3.5,
                  borderRadius: 8.5,
                  background: "#F4F4F5",
                  border: "0.5px solid #D4D4D8",
                  display: "grid",
                  gridTemplateColumns: "11px 11px",
                  gap: 3,
                  transform: "rotate(5deg)",
                }}
              >
                <span style={{ width: 11, height: 11, borderRadius: 3.5, background: "#18181B", display: "flex", alignItems: "center", justifyContent: "center" }}>
                  <span style={{ width: 3.5, height: 3.5, borderRadius: 99, background: "#FFFFFF" }} />
                </span>
                <span style={{ width: 11, height: 11, borderRadius: 3.5, background: "#FFFFFF", border: "0.5px solid #D4D4D8" }} />
                <span style={{ width: 11, height: 11, borderRadius: 3.5, background: "#D4D4D8" }} />
                <span style={{ width: 11, height: 11, borderRadius: 3.5, background: "#FFFFFF", border: "0.5px solid #D4D4D8" }} />
              </div>
              <div style={{ position: "relative", zIndex: 2, display: "flex", alignItems: "center" }}>
                <span
                  className="tp-tabular"
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 4,
                    fontSize: 9.5,
                    fontWeight: 600,
                    color: "#71717A",
                    background: "#F4F4F5",
                    border: "0.5px solid rgba(15,23,42,0.06)",
                    padding: "2px 6.5px",
                    borderRadius: 999,
                  }}
                >
                  <span style={{ width: 4, height: 4, borderRadius: 99, background: miniApps.length > 0 ? "#18181B" : "#A1A1AA" }} />
                  {miniApps.length} 应用
                </span>
              </div>
              <div style={{ position: "relative", zIndex: 2 }}>
                <div style={{ fontSize: 14.5, fontWeight: 680, color: "#18181B", letterSpacing: "-0.025em", lineHeight: 1.2 }}>
                  小程序
                </div>
                <div style={{ fontSize: 10, color: "#71717A", marginTop: 3, letterSpacing: "-0.01em" }}>
                  轻应用与巡检
                </div>
              </div>
            </button>
          </div>
        </div>

        {/* PLAN A: INLINE FILES HUB DIRECTLY ON WORKSPACE HOME (Real PDF/Doc/Canvas Previews!) */}
        <div style={{ display: "flex", flexDirection: "column", gap: 11 }}>
          {/* Files Header + Search + Upload */}
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
            <div style={{ display: "inline-flex", alignItems: "baseline", gap: 6 }}>
              <span style={{ fontSize: 16, fontWeight: 700, color: "#18181B", letterSpacing: "-0.02em" }}>文件</span>
              <span className="tp-tabular" style={{ fontSize: 11.5, color: "#A1A1AA" }}>
                {visibleFiles.length} 项
              </span>
            </div>
            <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
              <div style={{ display: "flex", alignItems: "center", gap: 5, height: 28, width: 132, padding: "0 9px", borderRadius: 999, background: "#F4F4F5" }}>
                <Search size={11.5} color="#A1A1AA" />
                <input
                  value={fileSearch}
                  onChange={(e) => setFileSearch(e.target.value)}
                  placeholder="搜索文件…"
                  style={{ flex: 1, minWidth: 0, border: "none", background: "transparent", fontSize: 11.5, outline: "none" }}
                />
                {fileSearch && (
                  <button type="button" onClick={() => setFileSearch("")} style={{ border: "none", background: "transparent", color: "#A1A1AA", padding: 0 }}>
                    <X size={11} />
                  </button>
                )}
              </div>
              <div style={{ position: "relative" }}>
                <button
                  type="button"
                  onClick={() => setFileAddOpen((v) => !v)}
                  style={{ height: 28, padding: "0 10px", borderRadius: 999, border: "none", background: "#18181B", color: "#FFFFFF", fontSize: 11.5, fontWeight: 600, display: "inline-flex", alignItems: "center", gap: 3 }}
                >
                  <Plus size={12} /> 上传
                </button>
                {fileAddOpen && (
                  <div style={{ position: "absolute", top: "100%", right: 0, marginTop: 6, width: 168, borderRadius: 14, background: "#FFFFFF", padding: 6, boxShadow: "0 12px 32px rgba(15,23,42,0.14)", border: "0.5px solid rgba(15,23,42,0.08)", zIndex: 90 }}>
                    {[
                      { Icon: Upload, label: "上传本地文件" },
                      { Icon: FolderPlus, label: "新建文件夹" },
                      { Icon: FileText, label: "新建文档 / 表格" },
                    ].map((act) => (
                      <button
                        key={act.label}
                        type="button"
                        onClick={() => setFileAddOpen(false)}
                        style={{ width: "100%", padding: "8px 10px", borderRadius: 9, border: "none", background: "transparent", display: "flex", alignItems: "center", gap: 8, fontSize: 12.5, color: "#18181B" }}
                      >
                        <act.Icon size={13.5} color="#71717A" />
                        <span>{act.label}</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* Folder Navigation Bar (when inside a folder) */}
          {currentFolderId && (
            <div style={{ display: "flex", alignItems: "center", gap: 6, overflowX: "auto" }}>
              <button
                type="button"
                onClick={() => setCurrentFolderId(docById.get(currentFolderId)?.parentId ?? null)}
                style={{ height: 26, padding: "0 9px", borderRadius: 999, border: "none", background: "#F4F4F5", color: "#18181B", fontSize: 11.5, fontWeight: 600, display: "inline-flex", alignItems: "center", gap: 3, flexShrink: 0 }}
              >
                <ArrowLeft size={12} /> 上一级
              </button>
              <button
                type="button"
                onClick={() => setCurrentFolderId(null)}
                style={{ height: 26, padding: "0 8px", borderRadius: 999, border: "none", background: "transparent", color: "#71717A", fontSize: 11.5, flexShrink: 0 }}
              >
                直接退出
              </button>
              <span style={{ fontSize: 12, fontWeight: 600, color: "#18181B", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                {fileBreadcrumbs[fileBreadcrumbs.length - 1]?.title}
              </span>
            </div>
          )}

          {/* Type Filter Pills: 全部 / 文件夹 / PDF / 文档 / 表格 / 画布 / 图片 */}
          <div style={{ display: "flex", alignItems: "center", gap: 6, overflowX: "auto", scrollbarWidth: "none" }}>
            {(
              [
                { id: "all" as const, label: "全部" },
                { id: "folder" as const, label: "文件夹" },
                { id: "pdf" as const, label: "PDF" },
                { id: "doc" as const, label: "文档" },
                { id: "sheet" as const, label: "表格" },
                { id: "canvas" as const, label: "画布" },
                { id: "image" as const, label: "图片" },
              ] as const
            ).map((t) => {
              const active = fileScope === t.id;
              return (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setFileScope(t.id)}
                  style={{
                    height: 27,
                    padding: "0 11px",
                    borderRadius: 999,
                    border: active ? "none" : "0.5px solid #E4E4E7",
                    background: active ? "#18181B" : "#FFFFFF",
                    color: active ? "#FFFFFF" : "#52525B",
                    fontSize: 11.5,
                    fontWeight: active ? 600 : 500,
                    whiteSpace: "nowrap",
                    flexShrink: 0,
                    cursor: "pointer",
                  }}
                >
                  {t.label}
                </button>
              );
            })}
          </div>

          {/* 3-Column Files Grid with Real PDF Page-1 / Image / Doc / Sheet / Canvas Thumbnails! */}
          <div style={{ display: "grid", gridTemplateColumns: "repeat(3, minmax(0, 1fr))", gap: 10 }}>
            {visibleFiles.map((item) => {
              const isFolder = item.kind === "folder";
              const kids = isFolder ? childrenByParent.get(item.id) ?? [] : [];
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    if (isFolder) setCurrentFolderId(item.id);
                    else onOpenDoc(item.id);
                  }}
                  className="tp-tap"
                  style={{ border: "none", background: "transparent", padding: 0, textAlign: "left", display: "flex", flexDirection: "column", alignItems: "stretch", minWidth: 0 }}
                >
                  {isFolder ? (
                    <div style={{ position: "relative", height: 84, paddingTop: 8 }}>
                      <div style={{ position: "absolute", top: 0, left: 0, width: "46%", height: 14, borderRadius: "6px 6px 0 0", background: "#E8E9EE" }} />
                      <div style={{ position: "absolute", inset: "8px 0 0 0", borderRadius: "4px 11px 11px 11px", background: "#ECEEF2" }} />
                      {kids.length > 0 && (
                        <div style={{ position: "absolute", top: 12, left: 7, right: 7, height: 30, borderRadius: 6, background: "#FFFFFF", boxShadow: "0 2px 5px rgba(15,23,42,0.05)" }} />
                      )}
                      <div style={{ position: "absolute", inset: "22px 0 0 0", borderRadius: 10, background: "linear-gradient(180deg, #FBFBFD 0%, #F3F4F7 100%)", boxShadow: "inset 0 1px 0 #FFFFFF, 0 1px 2px rgba(15,23,42,0.05)", padding: "7px 8px", display: "flex", flexDirection: "column", justifyContent: "space-between" }}>
                        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                          <div style={{ display: "flex", gap: 2.5 }}>
                            {kids.some((c) => c.kind === "pdf") && <span style={{ width: 4.5, height: 4.5, borderRadius: 99, background: "#DC2626" }} />}
                            {kids.some((c) => isImageDoc(c)) && <span style={{ width: 4.5, height: 4.5, borderRadius: 99, background: "#7C3AED" }} />}
                          </div>
                          <span className="tp-tabular" style={{ fontSize: 9.5, color: "#71717A", fontWeight: 550 }}>{kids.length} 项</span>
                        </div>
                        <span style={{ fontSize: 9.5, color: "#A1A1AA", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                          {kids.length === 0 ? "空目录" : `${kids.length} 份`}
                        </span>
                      </div>
                    </div>
                  ) : (
                    <MobileFileThumb item={item} apiBase={apiBase} height={84} />
                  )}
                  <div style={{ marginTop: 5, fontSize: 11.5, fontWeight: 550, color: "#18181B", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    {item.title}
                  </div>
                  <div style={{ fontSize: 9.5, color: "#A1A1AA", marginTop: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    {isFolder ? formatShortTime(item.updatedAt) : `${formatBytes(item.pdfSizeBytes || item.fileSizeBytes) || formatShortTime(item.updatedAt)}`}
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* ================================================================== */}
      {/* SUB-VIEW 1: NEW NATIVE MOBILE FILES CENTER (Zero Old DocsTab!)     */}
      {/* ================================================================== */}
      {subView === "docs" &&
        renderDedicatedSubView(
          "文件",
          <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
            {/* Compact Single-Screen Bot Activity Summary (Zero Horizontal Scroll!) */}
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              <button
                type="button"
                onClick={() => botActivity.latestFile && onOpenDoc(botActivity.latestFile.id)}
                className="tp-tap"
                style={{
                  width: "100%",
                  padding: "10px 12px",
                  borderRadius: 14,
                  border: "0.5px solid #EAEAEF",
                  background: "#FAFAFB",
                  textAlign: "left",
                  display: "flex",
                  alignItems: "center",
                  gap: 10,
                }}
              >
                {botActivity.luna ? (
                  <BotAvatar bot={botActivity.luna} size={28} state="idle" />
                ) : (
                  <span style={{ width: 28, height: 28, borderRadius: 9, background: "#18181B", color: "#FFFFFF", display: "inline-flex", alignItems: "center", justifyContent: "center", fontSize: 12, fontWeight: 700, flexShrink: 0 }}>
                    L
                  </span>
                )}
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 5 }}>
                    <span style={{ width: 6, height: 6, borderRadius: 99, background: "#4F46E5", flexShrink: 0 }} />
                    <span style={{ fontSize: 10.5, fontWeight: 600, color: "#52525B" }}>
                      {botActivity.luna?.name || "Luna"} 最新协作
                    </span>
                  </div>
                  <div style={{ fontSize: 12.5, fontWeight: 600, color: "#18181B", marginTop: 2, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    {botActivity.latestFile?.title || "暂无最新文档"}
                  </div>
                </div>
                <ChevronRight size={14} style={{ color: "#A1A1AA", flexShrink: 0 }} />
              </button>

              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
                <button
                  type="button"
                  onClick={() => botActivity.reviewFolder && setCurrentFolderId(botActivity.reviewFolder.id)}
                  className="tp-tap"
                  style={{
                    padding: "9px 11px",
                    borderRadius: 13,
                    border: "0.5px solid #EAEAEF",
                    background: "#FFFFFF",
                    textAlign: "left",
                    display: "flex",
                    alignItems: "center",
                    gap: 8,
                    minWidth: 0,
                  }}
                >
                  <span style={{ width: 26, height: 26, borderRadius: 8, background: "#FEF3C7", color: "#B45309", display: "inline-flex", alignItems: "center", justifyContent: "center", flexShrink: 0 }}>
                    <FileCheck2 size={13.5} />
                  </span>
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div style={{ fontSize: 10.5, fontWeight: 600, color: "#71717A" }}>待核查</div>
                    <div style={{ fontSize: 12, fontWeight: 600, color: "#18181B", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                      {botActivity.reviewFolder?.title || "全部已核查"}
                    </div>
                  </div>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setCurrentFolderId(null);
                    setFileScope("pdf");
                  }}
                  className="tp-tap"
                  style={{
                    padding: "9px 11px",
                    borderRadius: 13,
                    border: "0.5px solid #EAEAEF",
                    background: "#FFFFFF",
                    textAlign: "left",
                    display: "flex",
                    alignItems: "center",
                    gap: 8,
                    minWidth: 0,
                  }}
                >
                  <span style={{ width: 26, height: 26, borderRadius: 8, background: "#ECFDF5", color: "#047857", display: "inline-flex", alignItems: "center", justifyContent: "center", flexShrink: 0 }}>
                    <FileText size={13.5} />
                  </span>
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div style={{ fontSize: 10.5, fontWeight: 600, color: "#71717A" }}>文件总览</div>
                    <div className="tp-tabular" style={{ fontSize: 12, fontWeight: 600, color: "#18181B", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                      {botActivity.totalFolders} 目录 · {botActivity.totalFiles} 份
                    </div>
                  </div>
                </button>
              </div>
            </div>

            {/* In-Place Toolbar: Rich Type Filter Strip OR Folder Back + Search */}
            <div style={{ display: "flex", flexDirection: "column", gap: 8, paddingBottom: 8, borderBottom: "0.5px solid rgba(15,23,42,0.08)" }}>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                {currentFolderId ? (
                  <div style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0, overflowX: "auto" }}>
                    <button
                      type="button"
                      onClick={() => setCurrentFolderId(docById.get(currentFolderId)?.parentId ?? null)}
                      style={{ height: 26, padding: "0 9px", borderRadius: 999, border: "none", background: "#F4F4F5", color: "#18181B", fontSize: 11.5, fontWeight: 600, display: "inline-flex", alignItems: "center", gap: 3, flexShrink: 0 }}
                    >
                      <ArrowLeft size={12} /> 上一级
                    </button>
                    <button
                      type="button"
                      onClick={() => setCurrentFolderId(null)}
                      style={{ height: 26, padding: "0 8px", borderRadius: 999, border: "none", background: "transparent", color: "#71717A", fontSize: 11.5, flexShrink: 0 }}
                    >
                      直接退出
                    </button>
                    <span style={{ fontSize: 12, fontWeight: 600, color: "#18181B", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                      {fileBreadcrumbs[fileBreadcrumbs.length - 1]?.title}
                    </span>
                  </div>
                ) : (
                  <span className="tp-tabular" style={{ fontSize: 12, fontWeight: 600, color: "#71717A" }}>
                    共 {visibleFiles.length} 项
                  </span>
                )}

                <div style={{ display: "flex", alignItems: "center", gap: 6, height: 28, width: 146, padding: "0 9px", borderRadius: 999, background: "#F4F4F5", flexShrink: 0 }}>
                  <Search size={11.5} color="#A1A1AA" />
                  <input
                    value={fileSearch}
                    onChange={(e) => setFileSearch(e.target.value)}
                    placeholder="搜索文件名…"
                    style={{ flex: 1, minWidth: 0, border: "none", background: "transparent", fontSize: 11.5, outline: "none" }}
                  />
                  {fileSearch && (
                    <button type="button" onClick={() => setFileSearch("")} style={{ border: "none", background: "transparent", color: "#A1A1AA", padding: 0 }}>
                      <X size={11} />
                    </button>
                  )}
                </div>
              </div>

              {/* Scrollable Type Filter Pills: 全部 / 文件夹 / PDF / 文档 / 表格 / 画布 / 图片 */}
              <div style={{ display: "flex", alignItems: "center", gap: 6, overflowX: "auto", scrollbarWidth: "none" }}>
                {(
                  [
                    { id: "all" as const, label: "全部" },
                    { id: "folder" as const, label: "文件夹" },
                    { id: "pdf" as const, label: "PDF" },
                    { id: "doc" as const, label: "文档" },
                    { id: "sheet" as const, label: "表格" },
                    { id: "canvas" as const, label: "画布" },
                    { id: "image" as const, label: "图片" },
                  ] as const
                ).map((t) => {
                  const active = fileScope === t.id;
                  return (
                    <button
                      key={t.id}
                      type="button"
                      onClick={() => setFileScope(t.id)}
                      style={{
                        height: 26,
                        padding: "0 10px",
                        borderRadius: 999,
                        border: active ? "none" : "0.5px solid #E4E4E7",
                        background: active ? "#18181B" : "#FFFFFF",
                        color: active ? "#FFFFFF" : "#52525B",
                        fontSize: 11.5,
                        fontWeight: active ? 600 : 500,
                        whiteSpace: "nowrap",
                        flexShrink: 0,
                        cursor: "pointer",
                      }}
                    >
                      {t.label}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* 3-Column Sculptural Neutral Folders & Clean File Previews (NO 48-item truncation!) */}
            <div style={{ display: "grid", gridTemplateColumns: "repeat(3, minmax(0, 1fr))", gap: 10 }}>
              {visibleFiles.map((item) => {
                const isFolder = item.kind === "folder";
                const kids = isFolder ? childrenByParent.get(item.id) ?? [] : [];
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      if (isFolder) setCurrentFolderId(item.id);
                      else onOpenDoc(item.id);
                    }}
                    className="tp-tap"
                    style={{ border: "none", background: "transparent", padding: 0, textAlign: "left", display: "flex", flexDirection: "column", alignItems: "stretch", minWidth: 0 }}
                  >
                    {isFolder ? (
                      <div style={{ position: "relative", height: 78, paddingTop: 8 }}>
                        <div style={{ position: "absolute", top: 0, left: 0, width: "46%", height: 14, borderRadius: "6px 6px 0 0", background: "#E8E9EE" }} />
                        <div style={{ position: "absolute", inset: "8px 0 0 0", borderRadius: "4px 11px 11px 11px", background: "#ECEEF2" }} />
                        {kids.length > 0 && (
                          <div style={{ position: "absolute", top: 12, left: 7, right: 7, height: 28, borderRadius: 6, background: "#FFFFFF", boxShadow: "0 2px 5px rgba(15,23,42,0.05)" }} />
                        )}
                        <div style={{ position: "absolute", inset: "21px 0 0 0", borderRadius: 10, background: "linear-gradient(180deg, #FBFBFD 0%, #F3F4F7 100%)", boxShadow: "inset 0 1px 0 #FFFFFF, 0 1px 2px rgba(15,23,42,0.05)", padding: "7px 8px", display: "flex", flexDirection: "column", justifyContent: "space-between" }}>
                          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                            <div style={{ display: "flex", gap: 2.5 }}>
                              {kids.some((c) => c.kind === "pdf") && <span style={{ width: 4.5, height: 4.5, borderRadius: 99, background: "#DC2626" }} />}
                              {kids.some((c) => isImageDoc(c)) && <span style={{ width: 4.5, height: 4.5, borderRadius: 99, background: "#7C3AED" }} />}
                            </div>
                            <span className="tp-tabular" style={{ fontSize: 9.5, color: "#71717A", fontWeight: 550 }}>{kids.length} 项</span>
                          </div>
                          <span style={{ fontSize: 9.5, color: "#A1A1AA", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                            {kids.length === 0 ? "空目录" : `${kids.length} 份`}
                          </span>
                        </div>
                      </div>
                    ) : isImageDoc(item) && item.fileUrl ? (
                      <div style={{ height: 78, borderRadius: 10, overflow: "hidden", background: "#F4F4F5" }}>
                        <img
                          src={resolveAuthedMediaUrl(item.fileUrl, apiBase) || item.fileUrl}
                          alt={item.title}
                          loading="lazy"
                          style={{ width: "100%", height: "100%", objectFit: "cover", display: "block" }}
                        />
                      </div>
                    ) : item.kind === "design" || item.kind === "board" ? (
                      <div style={{ height: 78, borderRadius: 10, background: "#FAFAFB", border: "0.5px solid #EAEAEF", padding: 8, display: "flex", flexDirection: "column", justifyContent: "space-between", position: "relative", overflow: "hidden" }}>
                        <span style={{ fontSize: 8.5, fontWeight: 700, color: "#52525B", letterSpacing: "0.04em" }}>
                          {item.kind === "design" ? "UI 画布" : "白板"}
                        </span>
                        <div style={{ display: "grid", gridTemplateColumns: "1.2fr 1fr", gap: 4, alignItems: "end" }}>
                          <div style={{ height: 34, borderRadius: 5, background: "#FFFFFF", border: "0.5px solid #E4E4E7", padding: 4, display: "flex", flexDirection: "column", gap: 3 }}>
                            <div style={{ height: 5, width: "70%", borderRadius: 2, background: "#18181B" }} />
                            <div style={{ height: 3, width: "90%", borderRadius: 2, background: "#E4E4E7" }} />
                            <div style={{ height: 8, width: "100%", borderRadius: 3, background: "#F4F4F5", marginTop: "auto" }} />
                          </div>
                          <div style={{ height: 26, borderRadius: 5, background: "#FFFFFF", border: "0.5px solid #E4E4E7" }} />
                        </div>
                      </div>
                    ) : item.kind === "sheet" ? (
                      <div style={{ height: 78, borderRadius: 10, background: "#F5F5F7", padding: 7, display: "flex", flexDirection: "column", gap: 3 }}>
                        <span style={{ fontSize: 8.5, fontWeight: 700, color: "#059669" }}>表格</span>
                        <div style={{ flex: 1, display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 2 }}>
                          {Array.from({ length: 9 }).map((_, cIdx) => (
                            <div key={cIdx} style={{ borderRadius: 2, background: cIdx < 3 ? "#E4E4E7" : "#FFFFFF" }} />
                          ))}
                        </div>
                      </div>
                    ) : (
                      <div style={{ height: 78, borderRadius: 10, background: "#F5F5F7", padding: "8px 8px 0", display: "flex" }}>
                        <div style={{ flex: 1, borderRadius: "6px 6px 0 0", background: "#FFFFFF", padding: 7, boxShadow: "0 2px 8px rgba(15,23,42,0.05)", display: "flex", flexDirection: "column", justifyContent: "space-between", overflow: "hidden" }}>
                          <span style={{ fontSize: 8.5, fontWeight: 700, color: item.kind === "pdf" ? "#DC2626" : "#71717A" }}>
                            {item.kind === "pdf" ? "PDF" : "文档"}
                          </span>
                          {typeof item.content === "string" && item.content.trim() && !item.content.trim().startsWith("{") ? (
                            <div style={{ fontSize: 7.5, lineHeight: 1.35, color: "#52525B", display: "-webkit-box", WebkitLineClamp: 3, WebkitBoxOrient: "vertical", overflow: "hidden" }}>
                              {item.content.replace(/[#*_`>\[\]]/g, "").trim().slice(0, 70)}
                            </div>
                          ) : (
                            <div style={{ display: "flex", flexDirection: "column", gap: 3, paddingBottom: 4 }}>
                              <div style={{ height: 2.5, width: "80%", borderRadius: 99, background: "#ECECEF" }} />
                              <div style={{ height: 2.5, width: "58%", borderRadius: 99, background: "#F4F4F5" }} />
                            </div>
                          )}
                        </div>
                      </div>
                    )}
                    <div style={{ marginTop: 5, fontSize: 11.5, fontWeight: 550, color: "#18181B", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                      {item.title}
                    </div>
                    <div style={{ fontSize: 9.5, color: "#A1A1AA", marginTop: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                      {isFolder ? formatShortTime(item.updatedAt) : `${formatBytes(item.pdfSizeBytes || item.fileSizeBytes) || formatShortTime(item.updatedAt)}`}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>,
          <div style={{ position: "relative" }}>
            <button
              type="button"
              onClick={() => setFileAddOpen((v) => !v)}
              style={{ height: 28, padding: "0 10px", borderRadius: 999, border: "none", background: "#18181B", color: "#FFFFFF", fontSize: 11.5, fontWeight: 600, display: "inline-flex", alignItems: "center", gap: 4 }}
            >
              <Plus size={12.5} /> 上传
            </button>
            {fileAddOpen && (
              <div style={{ position: "absolute", top: "100%", right: 0, marginTop: 6, width: 170, borderRadius: 14, background: "#FFFFFF", padding: 6, boxShadow: "0 12px 32px rgba(15,23,42,0.14)", border: "0.5px solid rgba(15,23,42,0.08)", zIndex: 90 }}>
                {[
                  { Icon: Upload, label: "上传本地文件" },
                  { Icon: FolderPlus, label: "新建文件夹" },
                  { Icon: FileText, label: "新建文档 / 表格" },
                ].map((act) => (
                  <button
                    key={act.label}
                    type="button"
                    onClick={() => setFileAddOpen(false)}
                    style={{ width: "100%", padding: "8px 10px", borderRadius: 9, border: "none", background: "transparent", display: "flex", alignItems: "center", gap: 8, fontSize: 12.5, color: "#18181B" }}
                  >
                    <act.Icon size={13.5} color="#71717A" />
                    <span>{act.label}</span>
                  </button>
                ))}
              </div>
            )}
          </div>,
        )}

      {/* ================================================================== */}
      {/* SUB-VIEW 7: REAL PROJECT COLLABORATION HUB (Not a File Clone!)     */}
      {/* ================================================================== */}
      {subView === "project" && (() => {
        const proj = (snapshot.projects ?? []).find((p) => p.id === activeProjectId);
        if (!proj) return null;
        const projBots = (snapshot.bots ?? []).filter((b) => (proj.botIds ?? []).includes(b.id));
        const projGroups = (snapshot.groups ?? []).filter((g) => g.projectId === proj.id);
        const projDocs = allDocs.filter((d) => d.projectId === proj.id && d.kind !== "folder");
        return renderDedicatedSubView(
          proj.name,
          <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
            {/* Project Overview & Shared Markdown */}
            <div style={{ padding: "14px 15px", borderRadius: 16, background: "#FAFAFB", border: "0.5px solid #EAEAEF" }}>
              <div style={{ fontSize: 15, fontWeight: 700, color: "#18181B" }}>{proj.name}</div>
              {proj.description && (
                <div style={{ fontSize: 12.5, color: "#52525B", marginTop: 4, lineHeight: 1.5 }}>{proj.description}</div>
              )}
              {typeof proj.sharedMarkdown === "string" && proj.sharedMarkdown.trim() && (
                <div style={{ marginTop: 10, paddingTop: 10, borderTop: "0.5px solid #EAEAEF", fontSize: 12, color: "#3F3F46", lineHeight: 1.55, whiteSpace: "pre-wrap", maxHeight: 120, overflow: "hidden" }}>
                  {proj.sharedMarkdown.trim().slice(0, 260)}
                </div>
              )}
            </div>

            {/* Project Groups & Collaborating Bots */}
            {(projGroups.length > 0 || projBots.length > 0) && (
              <div>
                <div style={{ fontSize: 12, fontWeight: 650, color: "#71717A", marginBottom: 8 }}>
                  项目群聊与协作 Bot ({projGroups.length + projBots.length})
                </div>
                <div style={{ borderRadius: 16, background: "#FFFFFF", border: "0.5px solid #EAEAEF", overflow: "hidden" }}>
                  {projGroups.map((g, idx) => (
                    <button
                      key={g.id}
                      type="button"
                      onClick={() => {
                        setSubView(null);
                        onOpenThread(g.threadId);
                      }}
                      className="tp-tap"
                      style={{ width: "100%", padding: "11px 14px", border: "none", borderTop: idx > 0 ? "0.5px solid #F0F0F2" : "none", background: "transparent", display: "flex", alignItems: "center", justifyContent: "space-between", textAlign: "left" }}
                    >
                      <div>
                        <div style={{ fontSize: 13.5, fontWeight: 600, color: "#18181B" }}># {g.name}</div>
                        <div style={{ fontSize: 11, color: "#A1A1AA", marginTop: 1 }}>项目群聊 · 点击进入对话</div>
                      </div>
                      <ChevronRight size={14} color="#A1A1AA" />
                    </button>
                  ))}
                  {projBots.map((bot, idx) => (
                    <button
                      key={bot.id}
                      type="button"
                      onClick={() => {
                        setSubView(null);
                        onOpenThread(bot.dmThreadId);
                      }}
                      className="tp-tap"
                      style={{ width: "100%", padding: "10px 14px", border: "none", borderTop: projGroups.length > 0 || idx > 0 ? "0.5px solid #F0F0F2" : "none", background: "transparent", display: "flex", alignItems: "center", justifyContent: "space-between", textAlign: "left" }}
                    >
                      <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                        <BotAvatar bot={bot} size={32} showBusyDot />
                        <div>
                          <div style={{ fontSize: 13.5, fontWeight: 600, color: "#18181B" }}>{bot.name}</div>
                          <div style={{ fontSize: 11, color: "#A1A1AA" }}>{bot.title || "项目协作助理"}</div>
                        </div>
                      </div>
                      <ChevronRight size={14} color="#A1A1AA" />
                    </button>
                  ))}
                </div>
              </div>
            )}

            {/* Project Linked Documents */}
            <div>
              <div style={{ fontSize: 12, fontWeight: 650, color: "#71717A", marginBottom: 8 }}>
                项目关联资料 ({projDocs.length})
              </div>
              {projDocs.length === 0 ? (
                <div style={{ padding: "20px 0", textAlign: "center", fontSize: 12.5, color: "#A1A1AA", borderRadius: 14, background: "#FAFAFB" }}>
                  该项目暂无关联文档
                </div>
              ) : (
                <div style={{ borderRadius: 16, background: "#FFFFFF", border: "0.5px solid #EAEAEF", overflow: "hidden" }}>
                  {projDocs.slice(0, 20).map((doc, idx) => (
                    <button
                      key={doc.id}
                      type="button"
                      onClick={() => {
                        setSubView(null);
                        onOpenDoc(doc.id);
                      }}
                      className="tp-tap"
                      style={{ width: "100%", padding: "11px 14px", border: "none", borderTop: idx > 0 ? "0.5px solid #F0F0F2" : "none", background: "transparent", display: "flex", alignItems: "center", justifyContent: "space-between", textAlign: "left" }}
                    >
                      <div style={{ minWidth: 0 }}>
                        <div style={{ fontSize: 13.5, fontWeight: 550, color: "#18181B", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{doc.title}</div>
                        <div style={{ fontSize: 11, color: "#A1A1AA", marginTop: 1 }}>{formatShortTime(doc.updatedAt)}</div>
                      </div>
                      <ChevronRight size={14} color="#A1A1AA" style={{ flexShrink: 0 }} />
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>,
        );
      })()}

      {/* ================================================================== */}
      {/* SUB-VIEW 2: MODEL LAB (Instant Open from Snapshot + Tier Routing)  */}
      {/* ================================================================== */}
      {subView === "model_lab" && (
        <MobileModelLabSheet apiBase={apiBase} snapshot={snapshot} onClose={() => setSubView(null)} />
      )}

      {/* ================================================================== */}
      {/* SUB-VIEW 3: WORKFLOW NETWORKS (Full CRUD + Ordered Steps + Run)    */}
      {/* ================================================================== */}
      {subView === "workflows" &&
        renderDedicatedSubView(
          `工作流 (${workflowNets.length})`,
          <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            {wfNotice && (
              <div
                style={{
                  padding: "8px 12px",
                  borderRadius: 12,
                  background: "#18181B",
                  color: "#FFFFFF",
                  fontSize: 12,
                  fontWeight: 600,
                  display: "flex",
                  alignItems: "center",
                  gap: 6,
                }}
              >
                <Check size={13} />
                <span>{wfNotice}</span>
              </div>
            )}

            {workflowNets.length === 0 ? (
              <div
                style={{
                  padding: "44px 20px",
                  borderRadius: 18,
                  background: "#FAFAFA",
                  border: "0.5px solid #EAEAEF",
                  textAlign: "center",
                  display: "flex",
                  flexDirection: "column",
                  alignItems: "center",
                  gap: 10,
                }}
              >
                <div style={{ fontSize: 13.5, fontWeight: 600, color: "#18181B" }}>暂无工作流</div>
                <div style={{ fontSize: 12, color: "#71717A" }}>点击右上角「+ 新建」编排多 Bot 自动协作链路</div>
                <button
                  type="button"
                  onClick={openCreateWorkflow}
                  className="tp-tap"
                  style={{
                    marginTop: 4,
                    height: 34,
                    padding: "0 14px",
                    borderRadius: 999,
                    border: "none",
                    background: "#18181B",
                    color: "#FFFFFF",
                    fontSize: 12.5,
                    fontWeight: 600,
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 4,
                    cursor: "pointer",
                  }}
                >
                  <Plus size={13} /> 新建工作流
                </button>
              </div>
            ) : (
              <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                {workflowNets.map((net) => {
                  const isEnabled = net.enabled !== false;
                  const stepNodes = (net.nodes ?? []).filter((n) => n.type !== "trigger");
                  const runState = wfRunStatusMap[net.id];
                  return (
                    <div
                      key={net.id}
                      style={{
                        padding: "14px 15px",
                        borderRadius: 18,
                        background: "#FFFFFF",
                        border: "0.5px solid rgba(15,23,42,0.08)",
                        boxShadow: "0 2px 10px rgba(15,23,42,0.04)",
                        display: "flex",
                        flexDirection: "column",
                        gap: 9,
                        opacity: isEnabled ? 1 : 0.72,
                      }}
                    >
                      {/* Title + Enable Switch */}
                      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
                        <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0, flex: 1 }}>
                          <span
                            style={{
                              width: 7,
                              height: 7,
                              borderRadius: 99,
                              background: isEnabled ? "#18181B" : "#D4D4D8",
                              flexShrink: 0,
                            }}
                          />
                          <span
                            style={{
                              fontSize: 14.5,
                              fontWeight: 650,
                              color: "#18181B",
                              overflow: "hidden",
                              textOverflow: "ellipsis",
                              whiteSpace: "nowrap",
                            }}
                          >
                            {net.name}
                          </span>
                          {net.builtIn && (
                            <span
                              style={{
                                fontSize: 9.5,
                                fontWeight: 600,
                                padding: "1.5px 6px",
                                borderRadius: 999,
                                background: "#F4F4F5",
                                color: "#71717A",
                                flexShrink: 0,
                              }}
                            >
                              内置
                            </span>
                          )}
                        </div>
                        {/* Monochrome Toggle Switch */}
                        <button
                          type="button"
                          onClick={() => void handleToggleWorkflowEnabled(net)}
                          aria-label={isEnabled ? "停用工作流" : "启用工作流"}
                          style={{
                            width: 38,
                            height: 22,
                            borderRadius: 999,
                            border: "none",
                            padding: 2,
                            background: isEnabled ? "#18181B" : "#E4E4E7",
                            display: "inline-flex",
                            alignItems: "center",
                            justifyContent: isEnabled ? "flex-end" : "flex-start",
                            cursor: "pointer",
                            flexShrink: 0,
                          }}
                        >
                          <span style={{ width: 18, height: 18, borderRadius: 999, background: "#FFFFFF", boxShadow: "0 1px 2px rgba(0,0,0,0.16)" }} />
                        </button>
                      </div>

                      {net.description && (
                        <div style={{ fontSize: 12, color: "#71717A", lineHeight: 1.45 }}>
                          {net.description}
                        </div>
                      )}

                      {/* Ordered Step Chain */}
                      {stepNodes.length > 0 && (
                        <div style={{ display: "flex", alignItems: "center", gap: 5, flexWrap: "wrap" }}>
                          {stepNodes.slice(0, 5).map((node, nIdx) => {
                            const assigneeName =
                              (typeof node.config?.botName === "string" && node.config.botName) ||
                              botsList.find((b) => b.id === node.config?.botId)?.name;
                            return (
                              <React.Fragment key={node.id || nIdx}>
                                {nIdx > 0 && <span style={{ fontSize: 10, color: "#D4D4D8" }}>→</span>}
                                <span
                                  style={{
                                    fontSize: 11,
                                    color: "#3F3F46",
                                    background: "#F4F4F5",
                                    padding: "3px 8px",
                                    borderRadius: 7,
                                    display: "inline-flex",
                                    alignItems: "center",
                                    gap: 4,
                                  }}
                                >
                                  <span style={{ fontWeight: 650, color: "#A1A1AA" }}>{nIdx + 1}</span>
                                  <span>{node.label || node.type || "步骤"}</span>
                                  {assigneeName && (
                                    <span style={{ color: "#71717A", fontSize: 10 }}>· {assigneeName}</span>
                                  )}
                                </span>
                              </React.Fragment>
                            );
                          })}
                          {stepNodes.length > 5 && (
                            <span style={{ fontSize: 10.5, color: "#A1A1AA" }}>+{stepNodes.length - 5}</span>
                          )}
                        </div>
                      )}

                      {/* Bottom Action Row: 立即运行 / 编辑 / 删除 */}
                      <div
                        style={{
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "space-between",
                          gap: 8,
                          paddingTop: 8,
                          borderTop: "0.5px solid #F0F0F2",
                        }}
                      >
                        <button
                          type="button"
                          disabled={runState?.status === "running"}
                          onClick={() => void handleRunWorkflowNow(net)}
                          className="tp-tap"
                          style={{
                            height: 30,
                            padding: "0 12px",
                            borderRadius: 9,
                            border: "none",
                            background:
                              runState?.status === "ok"
                                ? "#18181B"
                                : runState?.status === "err"
                                  ? "#FEE2E2"
                                  : "#18181B",
                            color: runState?.status === "err" ? "#DC2626" : "#FFFFFF",
                            fontSize: 11.5,
                            fontWeight: 600,
                            display: "inline-flex",
                            alignItems: "center",
                            gap: 5,
                            cursor: "pointer",
                            opacity: runState?.status === "running" ? 0.65 : 1,
                          }}
                        >
                          {runState?.status === "ok" ? <Check size={12} /> : <Play size={11.5} />}
                          <span>{runState ? runState.text : "立即运行"}</span>
                        </button>

                        <div style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                          <button
                            type="button"
                            onClick={() => openEditWorkflow(net)}
                            className="tp-tap"
                            style={{
                              height: 30,
                              padding: "0 10px",
                              borderRadius: 9,
                              border: "0.5px solid #E4E4E7",
                              background: "#FFFFFF",
                              color: "#18181B",
                              fontSize: 11.5,
                              fontWeight: 600,
                              display: "inline-flex",
                              alignItems: "center",
                              gap: 4,
                              cursor: "pointer",
                            }}
                          >
                            <Pencil size={11.5} /> 编辑
                          </button>
                          {!net.builtIn && (
                            <button
                              type="button"
                              onClick={() => void handleDeleteWorkflow(net)}
                              title="删除工作流"
                              className="tp-tap"
                              style={{
                                width: 30,
                                height: 30,
                                borderRadius: 9,
                                border: "0.5px solid #E4E4E7",
                                background: "#FFFFFF",
                                color: "#71717A",
                                display: "inline-flex",
                                alignItems: "center",
                                justifyContent: "center",
                                cursor: "pointer",
                              }}
                            >
                              <Trash2 size={12.5} />
                            </button>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {/* Custom Monochrome Workflow Editor Bottom Sheet */}
            {wfEditorOpen && (
              <div
                onClick={() => !wfSaving && setWfEditorOpen(false)}
                style={{
                  position: "fixed",
                  inset: 0,
                  zIndex: 999,
                  background: "rgba(9, 9, 11, 0.44)",
                  display: "flex",
                  alignItems: "flex-end",
                  justifyContent: "center",
                }}
              >
                <div
                  onClick={(e) => e.stopPropagation()}
                  style={{
                    width: "100%",
                    maxWidth: 480,
                    maxHeight: "86vh",
                    background: "#FFFFFF",
                    borderTopLeftRadius: 22,
                    borderTopRightRadius: 22,
                    display: "flex",
                    flexDirection: "column",
                    overflow: "hidden",
                    boxShadow: "0 -12px 36px rgba(15,23,42,0.18)",
                    paddingBottom: "max(var(--tp-safe-bottom, 0px), env(safe-area-inset-bottom, 0px), 16px)",
                  }}
                >
                  <div
                    style={{
                      padding: "16px 18px 12px",
                      borderBottom: "0.5px solid #F0F0F2",
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                    }}
                  >
                    <span style={{ fontSize: 15.5, fontWeight: 700, color: "#18181B" }}>
                      {wfEditingId ? "编辑工作流" : "新建工作流"}
                    </span>
                    <button
                      type="button"
                      onClick={() => setWfEditorOpen(false)}
                      style={{
                        width: 28,
                        height: 28,
                        borderRadius: 999,
                        border: "none",
                        background: "#F4F4F5",
                        color: "#52525B",
                        display: "inline-flex",
                        alignItems: "center",
                        justifyContent: "center",
                        cursor: "pointer",
                      }}
                    >
                      <X size={15} />
                    </button>
                  </div>

                  <div style={{ flex: 1, overflowY: "auto", padding: "14px 18px", display: "flex", flexDirection: "column", gap: 12 }}>
                    <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                      <span style={{ fontSize: 11.5, fontWeight: 650, color: "#71717A" }}>名称</span>
                      <input
                        value={wfDraftName}
                        onChange={(e) => setWfDraftName(e.target.value)}
                        placeholder="如：每日研发日报汇总"
                        style={{
                          height: 40,
                          padding: "0 12px",
                          borderRadius: 11,
                          border: "0.5px solid #E4E4E7",
                          background: "#FAFAFA",
                          fontSize: 13.5,
                          fontWeight: 600,
                          color: "#18181B",
                          outline: "none",
                        }}
                      />
                    </div>

                    <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                      <span style={{ fontSize: 11.5, fontWeight: 650, color: "#71717A" }}>说明</span>
                      <input
                        value={wfDraftDesc}
                        onChange={(e) => setWfDraftDesc(e.target.value)}
                        placeholder="简述该工作流的触发目标与产出…"
                        style={{
                          height: 36,
                          padding: "0 12px",
                          borderRadius: 10,
                          border: "0.5px solid #E4E4E7",
                          background: "#FAFAFA",
                          fontSize: 12.5,
                          color: "#18181B",
                          outline: "none",
                        }}
                      />
                    </div>

                    {/* Editable Ordered Steps */}
                    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                        <span style={{ fontSize: 11.5, fontWeight: 650, color: "#71717A" }}>
                          执行步骤 ({wfDraftSteps.length})
                        </span>
                        <button
                          type="button"
                          onClick={() =>
                            setWfDraftSteps((prev) => [
                              ...prev,
                              {
                                id: `step_${Date.now()}_${prev.length + 1}`,
                                title: "",
                                botId: botsList[0]?.id ?? "",
                                instruction: "",
                              },
                            ])
                          }
                          style={{
                            height: 26,
                            padding: "0 9px",
                            borderRadius: 999,
                            border: "0.5px solid #E4E4E7",
                            background: "#FFFFFF",
                            color: "#18181B",
                            fontSize: 11,
                            fontWeight: 600,
                            display: "inline-flex",
                            alignItems: "center",
                            gap: 3,
                            cursor: "pointer",
                          }}
                        >
                          <Plus size={11} /> 添加步骤
                        </button>
                      </div>

                      {wfDraftSteps.map((step, sIdx) => (
                        <div
                          key={step.id}
                          style={{
                            padding: "11px 12px",
                            borderRadius: 13,
                            background: "#FAFAFA",
                            border: "0.5px solid #E4E4E7",
                            display: "flex",
                            flexDirection: "column",
                            gap: 8,
                          }}
                        >
                          <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                            <span
                              className="tp-tabular"
                              style={{
                                width: 20,
                                height: 20,
                                borderRadius: 6,
                                background: "#18181B",
                                color: "#FFFFFF",
                                fontSize: 10.5,
                                fontWeight: 700,
                                display: "inline-flex",
                                alignItems: "center",
                                justifyContent: "center",
                                flexShrink: 0,
                              }}
                            >
                              {sIdx + 1}
                            </span>
                            <input
                              value={step.title}
                              onChange={(e) => {
                                const val = e.target.value;
                                setWfDraftSteps((prev) =>
                                  prev.map((x, i) => (i === sIdx ? { ...x, title: val } : x)),
                                );
                              }}
                              placeholder={`步骤 ${sIdx + 1} 标题`}
                              style={{
                                flex: 1,
                                minWidth: 0,
                                height: 32,
                                padding: "0 9px",
                                borderRadius: 8,
                                border: "0.5px solid #E4E4E7",
                                background: "#FFFFFF",
                                fontSize: 12.5,
                                fontWeight: 550,
                                color: "#18181B",
                                outline: "none",
                              }}
                            />
                            <button
                              type="button"
                              disabled={sIdx === 0}
                              onClick={() =>
                                setWfDraftSteps((prev) => {
                                  if (sIdx <= 0) return prev;
                                  const next = [...prev];
                                  [next[sIdx - 1], next[sIdx]] = [next[sIdx]!, next[sIdx - 1]!];
                                  return next;
                                })
                              }
                              style={{
                                width: 26,
                                height: 26,
                                borderRadius: 7,
                                border: "none",
                                background: "#F4F4F5",
                                color: sIdx === 0 ? "#D4D4D8" : "#52525B",
                                display: "inline-flex",
                                alignItems: "center",
                                justifyContent: "center",
                                cursor: sIdx === 0 ? "default" : "pointer",
                              }}
                            >
                              <ArrowUp size={12} />
                            </button>
                            <button
                              type="button"
                              disabled={sIdx === wfDraftSteps.length - 1}
                              onClick={() =>
                                setWfDraftSteps((prev) => {
                                  if (sIdx >= prev.length - 1) return prev;
                                  const next = [...prev];
                                  [next[sIdx + 1], next[sIdx]] = [next[sIdx]!, next[sIdx + 1]!];
                                  return next;
                                })
                              }
                              style={{
                                width: 26,
                                height: 26,
                                borderRadius: 7,
                                border: "none",
                                background: "#F4F4F5",
                                color: sIdx === wfDraftSteps.length - 1 ? "#D4D4D8" : "#52525B",
                                display: "inline-flex",
                                alignItems: "center",
                                justifyContent: "center",
                                cursor: sIdx === wfDraftSteps.length - 1 ? "default" : "pointer",
                              }}
                            >
                              <ArrowDown size={12} />
                            </button>
                            {wfDraftSteps.length > 1 && (
                              <button
                                type="button"
                                onClick={() => setWfDraftSteps((prev) => prev.filter((_, i) => i !== sIdx))}
                                style={{
                                  width: 26,
                                  height: 26,
                                  borderRadius: 7,
                                  border: "none",
                                  background: "#F4F4F5",
                                  color: "#71717A",
                                  display: "inline-flex",
                                  alignItems: "center",
                                  justifyContent: "center",
                                  cursor: "pointer",
                                }}
                              >
                                <X size={12} />
                              </button>
                            )}
                          </div>

                          {/* Custom Monochrome Bot Chip Picker (ZERO native <select>!) */}
                          {botsList.length > 0 && (
                            <div style={{ display: "flex", alignItems: "center", gap: 5, flexWrap: "wrap" }}>
                              <span style={{ fontSize: 10.5, color: "#A1A1AA", marginRight: 2 }}>负责 Bot:</span>
                              {botsList.map((b) => {
                                const selected = step.botId === b.id;
                                return (
                                  <button
                                    key={b.id}
                                    type="button"
                                    onClick={() =>
                                      setWfDraftSteps((prev) =>
                                        prev.map((x, i) => (i === sIdx ? { ...x, botId: b.id } : x)),
                                      )
                                    }
                                    style={{
                                      height: 24,
                                      padding: "0 9px",
                                      borderRadius: 999,
                                      border: selected ? "none" : "0.5px solid #E4E4E7",
                                      background: selected ? "#18181B" : "#FFFFFF",
                                      color: selected ? "#FFFFFF" : "#52525B",
                                      fontSize: 11,
                                      fontWeight: selected ? 600 : 500,
                                      cursor: "pointer",
                                    }}
                                  >
                                    {b.name}
                                  </button>
                                );
                              })}
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>

                  <div style={{ padding: "12px 18px 4px", borderTop: "0.5px solid #F0F0F2", display: "flex", gap: 8 }}>
                    <button
                      type="button"
                      onClick={() => setWfEditorOpen(false)}
                      style={{
                        flex: 1,
                        height: 42,
                        borderRadius: 12,
                        border: "none",
                        background: "#F4F4F5",
                        color: "#52525B",
                        fontSize: 13.5,
                        fontWeight: 600,
                        cursor: "pointer",
                      }}
                    >
                      取消
                    </button>
                    <button
                      type="button"
                      disabled={!(wfDraftName ?? "").trim() || wfSaving}
                      onClick={() => void handleSaveWorkflow()}
                      style={{
                        flex: 2,
                        height: 42,
                        borderRadius: 12,
                        border: "none",
                        background: (wfDraftName ?? "").trim() ? "#18181B" : "#D4D4D8",
                        color: "#FFFFFF",
                        fontSize: 13.5,
                        fontWeight: 650,
                        cursor: "pointer",
                      }}
                    >
                      {wfSaving ? "保存中…" : wfEditingId ? "保存修改" : "创建工作流"}
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>,
          <button
            type="button"
            onClick={openCreateWorkflow}
            className="tp-tap"
            style={{
              height: 28,
              padding: "0 10px",
              borderRadius: 999,
              border: "none",
              background: "#18181B",
              color: "#FFFFFF",
              fontSize: 11.5,
              fontWeight: 600,
              display: "inline-flex",
              alignItems: "center",
              gap: 3,
              cursor: "pointer",
            }}
          >
            <Plus size={12} /> 新建
          </button>,
        )}

      {/* ================================================================== */}
      {/* SUB-VIEW 4: SKILLS TOOLBOX + GITHUB IMPORT & NVIDIA SCAN           */}
      {/* ================================================================== */}
      {subView === "skills" &&
        renderDedicatedSubView(
          "技能",
          <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
            {/* GitHub Skill Import + NVIDIA Security Scan (Matches Desktop!) */}
            <div style={{ padding: "12px 13px", borderRadius: 16, background: "#FAFAFB", border: "0.5px solid #EAEAEF", display: "flex", flexDirection: "column", gap: 8 }}>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                <span style={{ fontSize: 12, fontWeight: 650, color: "#18181B", display: "inline-flex", alignItems: "center", gap: 5 }}>
                  <Link2 size={13} /> 从 GitHub 导入技能
                </span>
                <span style={{ fontSize: 10, fontWeight: 600, color: "#059669", background: "#ECFDF5", padding: "2px 7px", borderRadius: 999, display: "inline-flex", alignItems: "center", gap: 3 }}>
                  <ShieldCheck size={10.5} /> NVIDIA 安全扫描
                </span>
              </div>
              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <input
                  value={githubSkillUrl}
                  onChange={(e) => setGithubSkillUrl(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") void handleImportGithubSkill();
                  }}
                  placeholder="粘贴 GitHub SKILL.md 链接…"
                  style={{ flex: 1, minWidth: 0, height: 34, padding: "0 11px", borderRadius: 10, border: "0.5px solid #E4E4E7", background: "#FFFFFF", fontSize: 12.5, outline: "none" }}
                />
                <button
                  type="button"
                  disabled={!(githubSkillUrl ?? "").trim() || importingSkill}
                  onClick={() => void handleImportGithubSkill()}
                  style={{
                    height: 34,
                    padding: "0 13px",
                    borderRadius: 10,
                    border: "none",
                    background: (githubSkillUrl ?? "").trim() && !importingSkill ? "#18181B" : "#D4D4D8",
                    color: "#FFFFFF",
                    fontSize: 12,
                    fontWeight: 600,
                    flexShrink: 0,
                  }}
                >
                  {importingSkill ? "拉取中…" : "导入"}
                </button>
              </div>
              {importFeedback && (
                <div style={{ fontSize: 11.5, color: importFeedback.kind === "err" ? "#DC2626" : "#059669" }}>
                  {importFeedback.text}
                </div>
              )}
            </div>

            {/* Desktop-Aligned Skill Toolbox: Enable/Disable Toggle + Bot Mount Chips + SKILL.md Editor */}
            <div>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, marginBottom: 8 }}>
                <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
                  <span style={{ fontSize: 12, fontWeight: 650, color: "#71717A" }}>
                    技能工具箱 ({allSkills.length})
                  </span>
                  {skillNotice && (
                    <span style={{ fontSize: 11, fontWeight: 600, color: "#059669", display: "inline-flex", alignItems: "center", gap: 2 }}>
                      <Check size={11} /> {skillNotice}
                    </span>
                  )}
                </div>
                <input
                  value={skillQuery}
                  onChange={(e) => setSkillQuery(e.target.value)}
                  placeholder="搜索技能…"
                  style={{ width: 132, height: 28, borderRadius: 999, border: "none", background: "#F4F4F5", padding: "0 10px", fontSize: 11.5, outline: "none" }}
                />
              </div>

              {/* Filter Pills: 全部 / 已启用 / 已停用 */}
              <div style={{ display: "flex", alignItems: "center", gap: 6, marginBottom: 10 }}>
                {(
                  [
                    { id: "all" as const, label: `全部 (${allSkills.length})` },
                    { id: "enabled" as const, label: `已启用 (${allSkills.filter((x) => x.installed !== false).length})` },
                    { id: "disabled" as const, label: `已停用 (${allSkills.filter((x) => x.installed === false).length})` },
                  ] as const
                ).map((f) => {
                  const active = skillFilter === f.id;
                  return (
                    <button
                      key={f.id}
                      type="button"
                      onClick={() => setSkillFilter(f.id)}
                      style={{
                        height: 26,
                        padding: "0 10px",
                        borderRadius: 999,
                        border: active ? "none" : "0.5px solid #E4E4E7",
                        background: active ? "#18181B" : "#FFFFFF",
                        color: active ? "#FFFFFF" : "#52525B",
                        fontSize: 11,
                        fontWeight: active ? 600 : 500,
                        cursor: "pointer",
                      }}
                    >
                      {f.label}
                    </button>
                  );
                })}
              </div>

              <div style={{ display: "flex", flexDirection: "column", gap: 9 }}>
                {allSkills
                  .filter((s) => {
                    if (skillFilter === "enabled" && s.installed === false) return false;
                    if (skillFilter === "disabled" && s.installed !== false) return false;
                    if ((skillQuery ?? "").trim()) {
                      return `${s.name} ${s.description || ""} ${s.category || ""}`
                        .toLowerCase()
                        .includes((skillQuery ?? "").trim().toLowerCase());
                    }
                    return true;
                  })
                  .slice(0, 40)
                  .map((s) => {
                    const isEditingSkill = editingSkillId === s.id;
                    const isEnabled = s.installed !== false;
                    const mountedBots = botsList.filter((b) => getBotSkillIds(b.id).includes(s.id));
                    const isMountOpen = mountBotSkillId === s.id;
                    return (
                      <div
                        key={s.id}
                        style={{
                          padding: "12px 13px",
                          borderRadius: 15,
                          background: "#FFFFFF",
                          boxShadow: isEditingSkill
                            ? "0 0 0 1px #18181B"
                            : "0 1px 6px rgba(15,23,42,0.045), inset 0 0 0 0.5px rgba(15,23,42,0.06)",
                          opacity: isEnabled || isEditingSkill ? 1 : 0.7,
                        }}
                      >
                        {isEditingSkill ? (
                          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                              <span style={{ fontSize: 12, fontWeight: 700, color: "#18181B", display: "inline-flex", alignItems: "center", gap: 4 }}>
                                <FileCode2 size={13} /> 编辑技能与 SKILL.md
                              </span>
                              <button
                                type="button"
                                onClick={() => setEditingSkillId(null)}
                                style={{ width: 24, height: 24, borderRadius: 999, border: "none", background: "#F4F4F5", color: "#52525B", display: "inline-flex", alignItems: "center", justifyContent: "center", cursor: "pointer" }}
                              >
                                <X size={12} />
                              </button>
                            </div>
                            <input
                              value={editSkillName}
                              onChange={(e) => setEditSkillName(e.target.value)}
                              placeholder="技能名称"
                              style={{ height: 34, padding: "0 10px", borderRadius: 9, border: "0.5px solid #E4E4E7", background: "#FAFAFA", fontSize: 13, fontWeight: 600, color: "#18181B", outline: "none" }}
                            />
                            <input
                              value={editSkillDesc}
                              onChange={(e) => setEditSkillDesc(e.target.value)}
                              placeholder="简短描述…"
                              style={{ height: 32, padding: "0 10px", borderRadius: 9, border: "0.5px solid #E4E4E7", background: "#FAFAFA", fontSize: 12, color: "#18181B", outline: "none" }}
                            />
                            <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                              <span style={{ fontSize: 10.5, fontWeight: 650, color: "#71717A" }}>
                                SKILL.md 正文 {loadingSkillMd ? "（加载中…）" : ""}
                              </span>
                              <textarea
                                value={editSkillContentMd}
                                onChange={(e) => setEditSkillContentMd(e.target.value)}
                                rows={7}
                                placeholder="编写给 Bot 的方法论与执行规范 (Markdown)…"
                                style={{
                                  padding: "9px 10px",
                                  borderRadius: 10,
                                  border: "0.5px solid #E4E4E7",
                                  background: "#FAFAFA",
                                  fontSize: 11.5,
                                  lineHeight: 1.5,
                                  fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
                                  color: "#18181B",
                                  outline: "none",
                                  resize: "vertical",
                                }}
                              />
                            </div>
                            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", paddingTop: 2 }}>
                              <button
                                type="button"
                                onClick={() => void handleDeleteSkill(s.id)}
                                style={{ height: 28, padding: "0 9px", borderRadius: 8, border: "none", background: "#FEE2E2", color: "#DC2626", fontSize: 11, fontWeight: 600, display: "inline-flex", alignItems: "center", gap: 3, cursor: "pointer" }}
                              >
                                <Trash2 size={11} /> 删除
                              </button>
                              <div style={{ display: "inline-flex", gap: 6 }}>
                                <button
                                  type="button"
                                  onClick={() => setEditingSkillId(null)}
                                  style={{ height: 28, padding: "0 10px", borderRadius: 8, border: "none", background: "#F4F4F5", color: "#52525B", fontSize: 11.5, fontWeight: 600, cursor: "pointer" }}
                                >
                                  取消
                                </button>
                                <button
                                  type="button"
                                  onClick={() => void handleSaveSkillEdit(s.id)}
                                  style={{ height: 28, padding: "0 12px", borderRadius: 8, border: "none", background: "#18181B", color: "#FFFFFF", fontSize: 11.5, fontWeight: 600, cursor: "pointer" }}
                                >
                                  保存
                                </button>
                              </div>
                            </div>
                          </div>
                        ) : (
                          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                            {/* Top Row: Name + Enable/Disable Toggle */}
                            <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 10 }}>
                              <div style={{ flex: 1, minWidth: 0 }}>
                                <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                                  <span style={{ fontSize: 13.5, fontWeight: 650, color: "#18181B" }}>{s.name}</span>
                                  {s.category && (
                                    <span style={{ fontSize: 9.5, fontWeight: 600, padding: "1.5px 6px", borderRadius: 999, background: "#F4F4F5", color: "#52525B" }}>
                                      {s.category}
                                    </span>
                                  )}
                                </div>
                                {s.description && (
                                  <div style={{ fontSize: 11.5, color: "#71717A", marginTop: 3, lineHeight: 1.45, display: "-webkit-box", WebkitLineClamp: 2, WebkitBoxOrient: "vertical", overflow: "hidden" }}>
                                    {s.description}
                                  </div>
                                )}
                              </div>
                              <button
                                type="button"
                                onClick={() => void handleToggleSkillInstalled(s)}
                                aria-label={isEnabled ? "停用技能" : "启用技能"}
                                style={{
                                  width: 36,
                                  height: 20,
                                  borderRadius: 999,
                                  border: "none",
                                  padding: 2,
                                  background: isEnabled ? "#18181B" : "#E4E4E7",
                                  display: "inline-flex",
                                  alignItems: "center",
                                  justifyContent: isEnabled ? "flex-end" : "flex-start",
                                  cursor: "pointer",
                                  flexShrink: 0,
                                }}
                              >
                                <span style={{ width: 16, height: 16, borderRadius: 999, background: "#FFFFFF", boxShadow: "0 1px 2px rgba(0,0,0,0.16)" }} />
                              </button>
                            </div>

                            {/* Mounted Bots Chips + Inline Monochrome Bot Picker */}
                            {botsList.length > 0 && (
                              <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                                <div style={{ display: "flex", alignItems: "center", gap: 5, flexWrap: "wrap" }}>
                                  <span style={{ fontSize: 10.5, color: "#A1A1AA", display: "inline-flex", alignItems: "center", gap: 3 }}>
                                    <Users size={10.5} /> 挂载:
                                  </span>
                                  {mountedBots.map((b) => (
                                    <span
                                      key={b.id}
                                      style={{
                                        fontSize: 10.5,
                                        fontWeight: 600,
                                        padding: "2px 7px",
                                        borderRadius: 999,
                                        background: "#18181B",
                                        color: "#FFFFFF",
                                      }}
                                    >
                                      {b.name}
                                    </span>
                                  ))}
                                  <button
                                    type="button"
                                    onClick={() => setMountBotSkillId(isMountOpen ? null : s.id)}
                                    style={{
                                      height: 21,
                                      padding: "0 7px",
                                      borderRadius: 999,
                                      border: "0.5px solid #E4E4E7",
                                      background: isMountOpen ? "#F4F4F5" : "#FFFFFF",
                                      color: "#52525B",
                                      fontSize: 10.5,
                                      fontWeight: 600,
                                      cursor: "pointer",
                                    }}
                                  >
                                    {isMountOpen ? "收起" : "+ 分配 Bot"}
                                  </button>
                                </div>

                                {isMountOpen && (
                                  <div
                                    style={{
                                      padding: "8px 9px",
                                      borderRadius: 10,
                                      background: "#FAFAFA",
                                      border: "0.5px solid #EAEAEF",
                                      display: "flex",
                                      alignItems: "center",
                                      gap: 6,
                                      flexWrap: "wrap",
                                    }}
                                  >
                                    {botsList.map((b) => {
                                      const mounted = getBotSkillIds(b.id).includes(s.id);
                                      return (
                                        <button
                                          key={b.id}
                                          type="button"
                                          onClick={() => void handleToggleSkillBotMount(s.id, b.id)}
                                          style={{
                                            height: 25,
                                            padding: "0 9px",
                                            borderRadius: 999,
                                            border: mounted ? "none" : "0.5px solid #E4E4E7",
                                            background: mounted ? "#18181B" : "#FFFFFF",
                                            color: mounted ? "#FFFFFF" : "#52525B",
                                            fontSize: 11,
                                            fontWeight: mounted ? 600 : 500,
                                            display: "inline-flex",
                                            alignItems: "center",
                                            gap: 4,
                                            cursor: "pointer",
                                          }}
                                        >
                                          {mounted && <Check size={10.5} />}
                                          <span>{b.name}</span>
                                        </button>
                                      );
                                    })}
                                  </div>
                                )}
                              </div>
                            )}

                            {/* Bottom Actions: NVIDIA Scan + SKILL.md View/Edit */}
                            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, paddingTop: 6, borderTop: "0.5px solid #F4F4F5" }}>
                              <span style={{ fontSize: 10.5, color: isEnabled ? "#52525B" : "#A1A1AA" }}>
                                {isEnabled ? "已启用" : "已停用"}
                              </span>
                              <div style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                                <button
                                  type="button"
                                  onClick={() => void handleScanSkillNvidia(s.id)}
                                  title="NVIDIA 安全扫描"
                                  style={{
                                    height: 26,
                                    padding: "0 8px",
                                    borderRadius: 8,
                                    border: "none",
                                    background:
                                      scanResultMap[s.id]?.status === "safe"
                                        ? "#ECFDF5"
                                        : scanResultMap[s.id]?.status === "warn"
                                          ? "#F4F4F5"
                                          : "#F4F4F5",
                                    color:
                                      scanResultMap[s.id]?.status === "safe"
                                        ? "#059669"
                                        : scanResultMap[s.id]?.status === "warn"
                                          ? "#DC2626"
                                          : "#52525B",
                                    fontSize: 10.5,
                                    fontWeight: 600,
                                    display: "inline-flex",
                                    alignItems: "center",
                                    gap: 3,
                                    cursor: "pointer",
                                  }}
                                >
                                  {scanResultMap[s.id]?.status === "warn" ? <ShieldAlert size={11} /> : <ShieldCheck size={11} />}
                                  <span>{scanResultMap[s.id]?.label || "安全扫描"}</span>
                                </button>
                                <button
                                  type="button"
                                  onClick={() => openSkillEditor(s)}
                                  title="查看 / 编辑 SKILL.md"
                                  style={{
                                    height: 26,
                                    padding: "0 9px",
                                    borderRadius: 8,
                                    border: "0.5px solid #E4E4E7",
                                    background: "#FFFFFF",
                                    color: "#18181B",
                                    fontSize: 10.5,
                                    fontWeight: 600,
                                    display: "inline-flex",
                                    alignItems: "center",
                                    gap: 4,
                                    cursor: "pointer",
                                  }}
                                >
                                  <FileCode2 size={11} /> SKILL.md
                                </button>
                              </div>
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })}
              </div>
            </div>
          </div>,
        )}

      {/* ================================================================== */}
      {/* SUB-VIEW 5: REAL MCP SERVERS + 6 NATIVE MAIL BRAND CARDS           */}
      {/* ================================================================== */}
      {subView === "mcp" &&
        renderDedicatedSubView(
          "MCP 与邮箱直连",
          <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
            {/* Native Mail Direct-Connect: 6 Split Brand Cards */}
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "0 2px" }}>
                <span style={{ fontSize: 12, fontWeight: 700, color: "#71717A", letterSpacing: "0.02em" }}>
                  原生邮箱直连 (IMAP / SMTP)
                </span>
                <span style={{ fontSize: 11, color: "#A1A1AA" }}>
                  已连 {nativeMailAccounts.length} 个
                </span>
              </div>
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
                {NATIVE_MAIL_PRESETS.map((preset) => {
                  const connected = nativeMailAccounts.filter((a) => matchMailPresetId(a) === preset.id);
                  return (
                    <button
                      key={preset.id}
                      type="button"
                      onClick={() => openMailPresetModal(preset)}
                      className="tp-tap"
                      style={{
                        display: "flex",
                        flexDirection: "column",
                        alignItems: "flex-start",
                        gap: 6,
                        padding: "12px 13px",
                        borderRadius: 15,
                        border: connected.length > 0 ? "1px solid #18181B" : "0.5px solid rgba(15,23,42,0.08)",
                        background: "#FFFFFF",
                        textAlign: "left",
                        cursor: "pointer",
                        boxShadow: "0 2px 8px rgba(15,23,42,0.04)",
                      }}
                    >
                      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", width: "100%" }}>
                        <span
                          style={{
                            width: 28,
                            height: 28,
                            borderRadius: 8,
                            background: connected.length > 0 ? "#18181B" : "#F4F4F5",
                            color: connected.length > 0 ? "#FFFFFF" : "#18181B",
                            display: "inline-flex",
                            alignItems: "center",
                            justifyContent: "center",
                          }}
                        >
                          <Mail size={14} />
                        </span>
                        {connected.length > 0 ? (
                          <span style={{ fontSize: 10.5, fontWeight: 650, color: "#059669" }}>
                            已连 {connected.length}
                          </span>
                        ) : (
                          <span style={{ fontSize: 10.5, fontWeight: 600, color: "#A1A1AA" }}>配置</span>
                        )}
                      </div>
                      <div style={{ minWidth: 0, width: "100%" }}>
                        <div style={{ fontSize: 13, fontWeight: 650, color: "#18181B" }}>{preset.cardTitle}</div>
                        <div
                          style={{
                            fontSize: 10.5,
                            color: "#71717A",
                            marginTop: 2,
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                            whiteSpace: "nowrap",
                          }}
                        >
                          {connected[0]?.email ?? preset.subtitle}
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>

              {nativeMailAccounts.length > 0 && (
                <div style={{ display: "flex", flexDirection: "column", gap: 6, marginTop: 4 }}>
                  {nativeMailAccounts.map((acc) => (
                    <div
                      key={acc.id}
                      style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 8,
                        padding: "9px 12px",
                        borderRadius: 12,
                        background: "#F9FAFB",
                        border: "0.5px solid rgba(15,23,42,0.06)",
                      }}
                    >
                      <div style={{ minWidth: 0 }}>
                        <div style={{ fontSize: 12.5, fontWeight: 600, color: "#18181B", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                          {acc.email}
                        </div>
                        <div style={{ fontSize: 10.5, color: "#71717A" }}>
                          {acc.imapHost || acc.label || "IMAP 直连"}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => void handleDisconnectNativeMail(acc.id)}
                        style={{
                          padding: "4px 9px",
                          borderRadius: 8,
                          border: "0.5px solid #E4E4E7",
                          background: "#FFFFFF",
                          color: "#71717A",
                          fontSize: 11,
                          fontWeight: 600,
                          cursor: "pointer",
                          flexShrink: 0,
                        }}
                      >
                        断开
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Third-Party App OAuth Direct-Connect (Composio / Mac Server OAuth) */}
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "0 2px" }}>
                <span style={{ fontSize: 12, fontWeight: 700, color: "#71717A", letterSpacing: "0.02em" }}>
                  第三方应用直连 (OAuth)
                </span>
                <span className="tp-tabular" style={{ fontSize: 11, color: "#A1A1AA" }}>
                  {composioLoading
                    ? "同步中…"
                    : `已连 ${composioApps.filter((a) => a.connected).length} / ${composioApps.length}`}
                </span>
              </div>

              {composioFeedback && (
                <div
                  style={{
                    padding: "9px 12px",
                    borderRadius: 12,
                    background: "#FAFAFA",
                    border: "0.5px solid #E4E4E7",
                    fontSize: 11.5,
                    color: "#52525B",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 8,
                  }}
                >
                  <span>{composioFeedback}</span>
                  <button
                    type="button"
                    onClick={() => setComposioFeedback(null)}
                    style={{ border: "none", background: "transparent", color: "#A1A1AA", padding: 0, cursor: "pointer" }}
                  >
                    <X size={13} />
                  </button>
                </div>
              )}

              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
                {composioApps.map((app) => {
                  const isBusy = composioBusySlug === app.slug;
                  const isAuthorizing = Boolean(composioAuthorizingUrls[app.slug]) || app.pending;
                  return (
                    <div
                      key={app.slug}
                      style={{
                        display: "flex",
                        flexDirection: "column",
                        justifyContent: "space-between",
                        gap: 10,
                        padding: "12px 12px 11px",
                        borderRadius: 15,
                        background: "#FFFFFF",
                        border: app.connected ? "1px solid #18181B" : "0.5px solid rgba(15,23,42,0.08)",
                        boxShadow: "0 2px 8px rgba(15,23,42,0.04)",
                      }}
                    >
                      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
                        <span
                          style={{
                            width: 28,
                            height: 28,
                            borderRadius: 8,
                            background: app.connected ? "#18181B" : "#F4F4F5",
                            color: app.connected ? "#FFFFFF" : "#18181B",
                            fontSize: 10.5,
                            fontWeight: 700,
                            letterSpacing: "-0.02em",
                            display: "inline-flex",
                            alignItems: "center",
                            justifyContent: "center",
                            flexShrink: 0,
                          }}
                        >
                          {app.monogram}
                        </span>
                        {app.connected ? (
                          <div style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>
                            <span
                              style={{
                                display: "inline-flex",
                                alignItems: "center",
                                gap: 4,
                                fontSize: 10,
                                fontWeight: 650,
                                color: "#18181B",
                              }}
                            >
                              <span style={{ width: 6, height: 6, borderRadius: 99, background: "#10B981" }} />
                              已连接
                            </span>
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => void handleDisconnectComposioApp(app)}
                              style={{
                                padding: "2px 6px",
                                borderRadius: 6,
                                border: "0.5px solid #E4E4E7",
                                background: "#FAFAFA",
                                color: "#71717A",
                                fontSize: 9.5,
                                fontWeight: 600,
                                cursor: "pointer",
                                opacity: isBusy ? 0.5 : 1,
                              }}
                            >
                              断开
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => void handleConnectComposioApp(app)}
                            className="tp-tap"
                            style={{
                              height: 24,
                              padding: "0 9px",
                              borderRadius: 999,
                              border: isAuthorizing ? "0.5px solid #18181B" : "none",
                              background: isAuthorizing ? "#FFFFFF" : "#18181B",
                              color: isAuthorizing ? "#18181B" : "#FFFFFF",
                              fontSize: 10.5,
                              fontWeight: 600,
                              cursor: "pointer",
                              opacity: isBusy ? 0.55 : 1,
                              flexShrink: 0,
                            }}
                          >
                            {isBusy ? "连接中…" : isAuthorizing ? "授权中…" : "连接"}
                          </button>
                        )}
                      </div>
                      <div style={{ minWidth: 0 }}>
                        <div style={{ fontSize: 13, fontWeight: 650, color: "#18181B", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                          {app.name}
                        </div>
                        <div style={{ fontSize: 10.5, color: "#71717A", marginTop: 2, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                          {app.description}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* MCP Servers (Real CRUD + Toggle + Expandable Details + Add Sheet) */}
            <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "0 2px" }}>
                <span style={{ fontSize: 12, fontWeight: 700, color: "#71717A" }}>
                  MCP 服务 ({mcpServers.length || 2})
                </span>
                <button
                  type="button"
                  onClick={() => {
                    setMcpDraftName("");
                    setMcpDraftTransport("http");
                    setMcpDraftCommandOrUrl("");
                    setMcpFeedback(null);
                    setMcpModalOpen(true);
                  }}
                  className="tp-tap"
                  style={{
                    height: 26,
                    padding: "0 10px",
                    borderRadius: 999,
                    border: "none",
                    background: "#18181B",
                    color: "#FFFFFF",
                    fontSize: 11,
                    fontWeight: 600,
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 3,
                    cursor: "pointer",
                  }}
                >
                  <Plus size={11.5} /> 添加 MCP
                </button>
              </div>
              {(mcpServers.length > 0
                ? mcpServers
                : ([
                    { id: "builtin_collab", name: "threepace_collab", transport: "stdio", commandOrUrl: "内置协同协议", enabled: true, status: "已连接", toolCount: 42 },
                    { id: "builtin_chrome", name: "chrome_devtools", transport: "stdio", commandOrUrl: "本地浏览器控制", enabled: true, status: "已连接", toolCount: 18 },
                  ] as McpServerListItem[])
              ).map((srv, idx) => {
                const isEnabled = srv.enabled !== false;
                const isExpanded = expandedMcpId === srv.id;
                const endpointText = srv.commandOrUrl || srv.url || srv.command || "本地 MCP Server";
                const toolsNum = srv.toolCount ?? srv.toolsCount ?? 0;
                const isBuiltinFallback = srv.id.startsWith("builtin_");
                return (
                  <div
                    key={srv.id || srv.name || idx}
                    style={{
                      borderRadius: 16,
                      background: "#FFFFFF",
                      boxShadow: "0 2px 10px rgba(15,23,42,0.045), inset 0 0 0 0.5px rgba(15,23,42,0.06)",
                      overflow: "hidden",
                      opacity: isEnabled ? 1 : 0.72,
                    }}
                  >
                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 10,
                        padding: "13px 14px",
                      }}
                    >
                      <button
                        type="button"
                        onClick={() => setExpandedMcpId(isExpanded ? null : srv.id)}
                        style={{
                          flex: 1,
                          minWidth: 0,
                          border: "none",
                          background: "transparent",
                          padding: 0,
                          display: "flex",
                          alignItems: "center",
                          gap: 11,
                          textAlign: "left",
                          cursor: "pointer",
                        }}
                      >
                        <span style={{ width: 34, height: 34, borderRadius: 10, background: "#F4F4F5", color: "#18181B", display: "inline-flex", alignItems: "center", justifyContent: "center", flexShrink: 0 }}>
                          <Cpu size={16} />
                        </span>
                        <div style={{ minWidth: 0, flex: 1 }}>
                          <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                            <span style={{ fontSize: 13.5, fontWeight: 650, color: "#18181B", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                              {srv.name}
                            </span>
                            <ChevronDown
                              size={13}
                              color="#A1A1AA"
                              style={{
                                flexShrink: 0,
                                transform: isExpanded ? "rotate(180deg)" : "rotate(0deg)",
                                transition: "transform 160ms ease",
                              }}
                            />
                          </div>
                          <div style={{ fontSize: 11, color: "#71717A", marginTop: 2, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                            {endpointText}
                            {toolsNum > 0 ? ` · ${toolsNum} 工具` : ""}
                          </div>
                        </div>
                      </button>

                      {/* Monochrome Enable/Disable Toggle */}
                      <button
                        type="button"
                        onClick={() => void handleToggleMcpServer(srv)}
                        aria-label={isEnabled ? "停用 MCP" : "启用 MCP"}
                        style={{
                          width: 36,
                          height: 20,
                          borderRadius: 999,
                          border: "none",
                          padding: 2,
                          background: isEnabled ? "#18181B" : "#E4E4E7",
                          display: "inline-flex",
                          alignItems: "center",
                          justifyContent: isEnabled ? "flex-end" : "flex-start",
                          cursor: "pointer",
                          flexShrink: 0,
                        }}
                      >
                        <span style={{ width: 16, height: 16, borderRadius: 999, background: "#FFFFFF", boxShadow: "0 1px 2px rgba(0,0,0,0.16)" }} />
                      </button>
                    </div>

                    {/* Expandable Tools Count / Status / Delete Panel */}
                    {isExpanded && (
                      <div
                        style={{
                          padding: "10px 14px 12px",
                          background: "#FAFAFA",
                          borderTop: "0.5px solid #F0F0F2",
                          display: "flex",
                          flexDirection: "column",
                          gap: 8,
                        }}
                      >
                        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                          <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                            <span style={{ fontSize: 10.5, fontWeight: 600, padding: "2px 7px", borderRadius: 999, background: "#FFFFFF", border: "0.5px solid #E4E4E7", color: "#3F3F46" }}>
                              {(srv.transport || "http").toUpperCase()}
                            </span>
                            <span className="tp-tabular" style={{ fontSize: 10.5, fontWeight: 600, padding: "2px 7px", borderRadius: 999, background: "#FFFFFF", border: "0.5px solid #E4E4E7", color: "#3F3F46" }}>
                              {toolsNum} 个可用工具
                            </span>
                            <span style={{ display: "inline-flex", alignItems: "center", gap: 4, fontSize: 10.5, fontWeight: 600, color: isEnabled ? "#18181B" : "#A1A1AA" }}>
                              <span style={{ width: 5, height: 5, borderRadius: 99, background: isEnabled ? "#18181B" : "#D4D4D8" }} />
                              {srv.status || (isEnabled ? "运行中" : "已停用")}
                            </span>
                          </div>
                          {!isBuiltinFallback && (
                            <button
                              type="button"
                              onClick={() => void handleDeleteMcpServer(srv.id)}
                              style={{
                                height: 26,
                                padding: "0 8px",
                                borderRadius: 8,
                                border: "0.5px solid #E4E4E7",
                                background: "#FFFFFF",
                                color: "#DC2626",
                                fontSize: 11,
                                fontWeight: 600,
                                display: "inline-flex",
                                alignItems: "center",
                                gap: 3,
                                cursor: "pointer",
                                flexShrink: 0,
                              }}
                            >
                              <Trash2 size={11} /> 删除
                            </button>
                          )}
                        </div>
                        <div
                          style={{
                            fontSize: 11,
                            color: "#71717A",
                            fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
                            background: "#FFFFFF",
                            padding: "6px 8px",
                            borderRadius: 8,
                            border: "0.5px solid #EAEAEF",
                            wordBreak: "break-all",
                          }}
                        >
                          {endpointText}
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>

            {/* Custom Monochrome Add MCP Server Bottom Sheet */}
            {mcpModalOpen && (
              <div
                onClick={() => !mcpSubmitting && setMcpModalOpen(false)}
                style={{
                  position: "fixed",
                  inset: 0,
                  zIndex: 999,
                  background: "rgba(9, 9, 11, 0.44)",
                  display: "flex",
                  alignItems: "flex-end",
                  justifyContent: "center",
                }}
              >
                <div
                  onClick={(e) => e.stopPropagation()}
                  style={{
                    width: "100%",
                    maxWidth: 460,
                    background: "#FFFFFF",
                    borderTopLeftRadius: 22,
                    borderTopRightRadius: 22,
                    padding: "18px 18px calc(24px + max(var(--tp-safe-bottom, 0px), env(safe-area-inset-bottom, 0px)))",
                    display: "flex",
                    flexDirection: "column",
                    gap: 12,
                    boxShadow: "0 -12px 36px rgba(15,23,42,0.16)",
                  }}
                >
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                    <div>
                      <div style={{ fontSize: 15.5, fontWeight: 700, color: "#18181B" }}>添加 MCP 服务</div>
                      <div style={{ fontSize: 11.5, color: "#71717A", marginTop: 2 }}>
                        支持远程 Streamable HTTP / SSE URL 或本地 Stdio 命令
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => setMcpModalOpen(false)}
                      style={{
                        width: 28,
                        height: 28,
                        borderRadius: 999,
                        border: "none",
                        background: "#F4F4F5",
                        color: "#52525B",
                        display: "inline-flex",
                        alignItems: "center",
                        justifyContent: "center",
                        cursor: "pointer",
                      }}
                    >
                      <X size={15} />
                    </button>
                  </div>

                  {/* Transport Chips */}
                  <div style={{ display: "flex", gap: 6 }}>
                    {(
                      [
                        { id: "http" as const, label: "HTTP / SSE URL" },
                        { id: "stdio" as const, label: "Stdio 本地命令" },
                      ] as const
                    ).map((t) => {
                      const active = mcpDraftTransport === t.id;
                      return (
                        <button
                          key={t.id}
                          type="button"
                          onClick={() => setMcpDraftTransport(t.id)}
                          style={{
                            flex: 1,
                            height: 32,
                            borderRadius: 10,
                            border: active ? "none" : "0.5px solid #E4E4E7",
                            background: active ? "#18181B" : "#FAFAFA",
                            color: active ? "#FFFFFF" : "#52525B",
                            fontSize: 12,
                            fontWeight: 600,
                            cursor: "pointer",
                          }}
                        >
                          {t.label}
                        </button>
                      );
                    })}
                  </div>

                  <input
                    value={mcpDraftName}
                    onChange={(e) => setMcpDraftName(e.target.value)}
                    placeholder="服务名称（如：github-mcp、notion）"
                    style={{
                      height: 40,
                      padding: "0 12px",
                      borderRadius: 11,
                      border: "0.5px solid #E4E4E7",
                      background: "#FAFAFA",
                      fontSize: 13.5,
                      color: "#18181B",
                      outline: "none",
                    }}
                  />
                  <input
                    value={mcpDraftCommandOrUrl}
                    onChange={(e) => setMcpDraftCommandOrUrl(e.target.value)}
                    placeholder={mcpDraftTransport === "http" ? "https://mcp.example.com/sse" : "npx -y @modelcontextprotocol/server-filesystem"}
                    style={{
                      height: 40,
                      padding: "0 12px",
                      borderRadius: 11,
                      border: "0.5px solid #E4E4E7",
                      background: "#FAFAFA",
                      fontSize: 13,
                      fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
                      color: "#18181B",
                      outline: "none",
                    }}
                  />

                  {mcpFeedback && (
                    <div style={{ fontSize: 12, color: "#DC2626", padding: "0 2px" }}>{mcpFeedback}</div>
                  )}

                  <button
                    type="button"
                    disabled={mcpSubmitting}
                    onClick={() => void handleCreateMcpServer()}
                    className="tp-tap"
                    style={{
                      height: 44,
                      borderRadius: 13,
                      border: "none",
                      background: "#18181B",
                      color: "#FFFFFF",
                      fontSize: 14,
                      fontWeight: 650,
                      cursor: "pointer",
                      opacity: mcpSubmitting ? 0.6 : 1,
                    }}
                  >
                    {mcpSubmitting ? "正在添加…" : "确认添加 MCP"}
                  </button>
                </div>
              </div>
            )}

            {/* Pre-filled Native Mail Connect Sheet */}
            {mailModalPreset && (
              <div
                onClick={() => !mailSubmitting && setMailModalPreset(null)}
                style={{
                  position: "fixed",
                  inset: 0,
                  zIndex: 999,
                  background: "rgba(9, 9, 11, 0.42)",
                  display: "flex",
                  alignItems: "flex-end",
                  justifyContent: "center",
                }}
              >
                <div
                  onClick={(e) => e.stopPropagation()}
                  style={{
                    width: "100%",
                    maxWidth: 460,
                    background: "#FFFFFF",
                    borderTopLeftRadius: 22,
                    borderTopRightRadius: 22,
                    padding: "18px 18px calc(24px + env(safe-area-inset-bottom, 0px))",
                    display: "flex",
                    flexDirection: "column",
                    gap: 12,
                    boxShadow: "0 -12px 36px rgba(15,23,42,0.16)",
                  }}
                >
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                    <div>
                      <div style={{ fontSize: 15.5, fontWeight: 700, color: "#18181B" }}>
                        连接 {mailModalPreset.cardTitle}
                      </div>
                      <div style={{ fontSize: 11.5, color: "#71717A", marginTop: 2 }}>
                        {mailModalPreset.hint}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => setMailModalPreset(null)}
                      style={{
                        width: 28,
                        height: 28,
                        borderRadius: 99,
                        border: "none",
                        background: "#F4F4F5",
                        color: "#52525B",
                        display: "inline-flex",
                        alignItems: "center",
                        justifyContent: "center",
                        cursor: "pointer",
                      }}
                    >
                      <X size={15} />
                    </button>
                  </div>

                  <input
                    type="email"
                    value={mailEmail}
                    onChange={(e) => setMailEmail(e.target.value)}
                    placeholder={mailModalPreset.placeholder}
                    style={{
                      height: 40,
                      padding: "0 12px",
                      borderRadius: 11,
                      border: "0.5px solid #E4E4E7",
                      background: "#FAFAFA",
                      fontSize: 13.5,
                      color: "#18181B",
                      outline: "none",
                    }}
                  />
                  <input
                    type="password"
                    value={mailPassword}
                    onChange={(e) => setMailPassword(e.target.value)}
                    placeholder="应用专用密码 / 授权码"
                    style={{
                      height: 40,
                      padding: "0 12px",
                      borderRadius: 11,
                      border: "0.5px solid #E4E4E7",
                      background: "#FAFAFA",
                      fontSize: 13.5,
                      color: "#18181B",
                      outline: "none",
                    }}
                  />
                  <div style={{ display: "grid", gridTemplateColumns: "1fr 78px", gap: 8 }}>
                    <input
                      type="text"
                      value={mailImapHost}
                      onChange={(e) => setMailImapHost(e.target.value)}
                      placeholder="IMAP 主机 (如 imap.example.com)"
                      style={{
                        height: 38,
                        padding: "0 11px",
                        borderRadius: 10,
                        border: "0.5px solid #E4E4E7",
                        background: "#FAFAFA",
                        fontSize: 12.5,
                        color: "#18181B",
                        outline: "none",
                      }}
                    />
                    <input
                      type="text"
                      value={mailImapPort}
                      onChange={(e) => setMailImapPort(e.target.value)}
                      placeholder="993"
                      style={{
                        height: 38,
                        padding: "0 10px",
                        borderRadius: 10,
                        border: "0.5px solid #E4E4E7",
                        background: "#FAFAFA",
                        fontSize: 12.5,
                        color: "#18181B",
                        outline: "none",
                      }}
                    />
                  </div>
                  <div style={{ display: "grid", gridTemplateColumns: "1fr 78px", gap: 8 }}>
                    <input
                      type="text"
                      value={mailSmtpHost}
                      onChange={(e) => setMailSmtpHost(e.target.value)}
                      placeholder="SMTP 主机 (如 smtp.example.com)"
                      style={{
                        height: 38,
                        padding: "0 11px",
                        borderRadius: 10,
                        border: "0.5px solid #E4E4E7",
                        background: "#FAFAFA",
                        fontSize: 12.5,
                        color: "#18181B",
                        outline: "none",
                      }}
                    />
                    <input
                      type="text"
                      value={mailSmtpPort}
                      onChange={(e) => setMailSmtpPort(e.target.value)}
                      placeholder="587"
                      style={{
                        height: 38,
                        padding: "0 10px",
                        borderRadius: 10,
                        border: "0.5px solid #E4E4E7",
                        background: "#FAFAFA",
                        fontSize: 12.5,
                        color: "#18181B",
                        outline: "none",
                      }}
                    />
                  </div>

                  {mailFeedback && (
                    <div style={{ fontSize: 12, color: "#DC2626", padding: "0 2px" }}>
                      {mailFeedback}
                    </div>
                  )}

                  <button
                    type="button"
                    disabled={mailSubmitting}
                    onClick={() => void handleSaveNativeMail()}
                    className="tp-tap"
                    style={{
                      height: 44,
                      borderRadius: 13,
                      border: "none",
                      background: "#18181B",
                      color: "#FFFFFF",
                      fontSize: 14,
                      fontWeight: 650,
                      cursor: "pointer",
                      opacity: mailSubmitting ? 0.6 : 1,
                    }}
                  >
                    {mailSubmitting ? "正在验证连接…" : "验证并连接邮箱"}
                  </button>
                </div>
              </div>
            )}
          </div>,
        )}

      {/* ================================================================== */}
      {/* SUB-VIEW 6: MINIAPPS LAUNCHER + EDITOR + AUTOMATIONS + DELETE      */}
      {/* ================================================================== */}
      {subView === "miniapps" &&
        renderDedicatedSubView(
          `小程序 (${miniApps.length})`,
          <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            {miniApps.length === 0 ? (
              <div
                style={{
                  padding: "44px 20px",
                  borderRadius: 18,
                  background: "#FAFAFA",
                  border: "0.5px solid #EAEAEF",
                  textAlign: "center",
                  display: "flex",
                  flexDirection: "column",
                  alignItems: "center",
                  gap: 10,
                }}
              >
                <div style={{ fontSize: 13.5, fontWeight: 600, color: "#18181B" }}>暂无已安装的小程序</div>
                <div style={{ fontSize: 12, color: "#71717A" }}>添加常用 Web 工具或内部看板，一键启动与自动巡检</div>
                <button
                  type="button"
                  onClick={openCreateMiniAppSheet}
                  className="tp-tap"
                  style={{
                    marginTop: 4,
                    height: 34,
                    padding: "0 14px",
                    borderRadius: 999,
                    border: "none",
                    background: "#18181B",
                    color: "#FFFFFF",
                    fontSize: 12.5,
                    fontWeight: 600,
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 4,
                    cursor: "pointer",
                  }}
                >
                  <Plus size={13} /> 添加小程序
                </button>
              </div>
            ) : (
              <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                {miniApps.map((app) => {
                  const automationsList = Array.isArray(app.automations) ? app.automations : [];
                  const autoCount = automationsList.length;
                  const hostText = extractMiniAppHost(app.url);
                  const isSignedIn = Boolean(app.sessionSignedIn);
                  return (
                    <div
                      key={app.id}
                      style={{
                        padding: "13px 14px",
                        borderRadius: 18,
                        background: "#FFFFFF",
                        boxShadow: "0 2px 12px rgba(15,23,42,0.05), inset 0 0 0 0.5px rgba(15,23,42,0.06)",
                        display: "flex",
                        flexDirection: "column",
                        gap: 11,
                      }}
                    >
                      <div style={{ display: "flex", alignItems: "flex-start", gap: 12 }}>
                        {/* Clean Favicon or Monochrome Monogram */}
                        <span
                          style={{
                            width: 44,
                            height: 44,
                            borderRadius: 12,
                            background: "#F4F4F5",
                            border: "0.5px solid rgba(15,23,42,0.06)",
                            display: "inline-flex",
                            alignItems: "center",
                            justifyContent: "center",
                            overflow: "hidden",
                            flexShrink: 0,
                          }}
                        >
                          {app.cachedIconDataUrl ? (
                            <img src={app.cachedIconDataUrl} alt={app.name} style={{ width: 28, height: 28, objectFit: "contain" }} />
                          ) : app.name ? (
                            <span style={{ fontSize: 14, fontWeight: 700, color: "#18181B", letterSpacing: "-0.02em" }}>
                              {getMiniAppMonogram(app.name)}
                            </span>
                          ) : (
                            <Globe size={19} color="#52525B" />
                          )}
                        </span>

                        <div style={{ flex: 1, minWidth: 0 }}>
                          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
                            <span style={{ fontSize: 14.5, fontWeight: 650, color: "#18181B", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                              {app.name}
                            </span>
                            <span
                              style={{
                                display: "inline-flex",
                                alignItems: "center",
                                gap: 4,
                                fontSize: 10,
                                fontWeight: 600,
                                padding: "2px 7.5px",
                                borderRadius: 999,
                                background: isSignedIn ? "#18181B" : "#F4F4F5",
                                color: isSignedIn ? "#FFFFFF" : "#71717A",
                                flexShrink: 0,
                              }}
                            >
                              {isSignedIn ? "已登录" : "未登录"}
                            </span>
                          </div>

                          {hostText && (
                            <div
                              style={{
                                fontSize: 11,
                                color: "#A1A1AA",
                                fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
                                marginTop: 2,
                                overflow: "hidden",
                                textOverflow: "ellipsis",
                                whiteSpace: "nowrap",
                              }}
                            >
                              {hostText}
                            </div>
                          )}

                          {app.description && (
                            <div
                              style={{
                                fontSize: 11.5,
                                color: "#71717A",
                                marginTop: 3,
                                lineHeight: 1.45,
                                display: "-webkit-box",
                                WebkitLineClamp: 2,
                                WebkitBoxOrient: "vertical",
                                overflow: "hidden",
                              }}
                            >
                              {app.description}
                            </div>
                          )}
                        </div>
                      </div>

                      {/* Footer Bar: Automations Count + Open / Edit / Delete */}
                      <div
                        style={{
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "space-between",
                          gap: 8,
                          paddingTop: 9,
                          borderTop: "0.5px solid #F4F4F5",
                        }}
                      >
                        <span
                          className="tp-tabular"
                          style={{
                            fontSize: 10.5,
                            fontWeight: 600,
                            padding: "3px 8px",
                            borderRadius: 999,
                            background: "#F4F4F5",
                            color: autoCount > 0 ? "#18181B" : "#A1A1AA",
                          }}
                        >
                          {autoCount} 项自动化
                        </span>

                        <div style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                          <button
                            type="button"
                            onClick={() => openEditMiniAppSheet(app)}
                            className="tp-tap"
                            style={{
                              height: 28,
                              padding: "0 10px",
                              borderRadius: 9,
                              border: "0.5px solid #E4E4E7",
                              background: "#FFFFFF",
                              color: "#18181B",
                              fontSize: 11.5,
                              fontWeight: 600,
                              display: "inline-flex",
                              alignItems: "center",
                              gap: 4,
                              cursor: "pointer",
                            }}
                          >
                            <Pencil size={11.5} /> 编辑
                          </button>

                          <button
                            type="button"
                            onClick={() => void handleDeleteMiniApp(app.id)}
                            title="删除小程序"
                            className="tp-tap"
                            style={{
                              height: 28,
                              padding: "0 9px",
                              borderRadius: 9,
                              border: "0.5px solid #EAEAEF",
                              background: "#FAFAFA",
                              color: "#71717A",
                              fontSize: 11.5,
                              fontWeight: 600,
                              display: "inline-flex",
                              alignItems: "center",
                              gap: 3,
                              cursor: "pointer",
                            }}
                          >
                            <Trash2 size={11.5} /> 删除
                          </button>

                          <button
                            type="button"
                            onClick={() => {
                              setSubView(null);
                              onOpenMiniApp(app.id);
                            }}
                            className="tp-tap"
                            style={{
                              height: 28,
                              padding: "0 12px",
                              borderRadius: 9,
                              border: "none",
                              background: "#18181B",
                              color: "#FFFFFF",
                              fontSize: 11.5,
                              fontWeight: 650,
                              display: "inline-flex",
                              alignItems: "center",
                              gap: 4,
                              cursor: "pointer",
                            }}
                          >
                            <ExternalLink size={11.5} /> 打开
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {/* Custom Monochrome Create / Edit MiniApp Bottom Sheet */}
            {miniAppModalOpen && (
              <div
                onClick={() => !miniAppSubmitting && setMiniAppModalOpen(false)}
                style={{
                  position: "fixed",
                  inset: 0,
                  zIndex: 999,
                  background: "rgba(9, 9, 11, 0.44)",
                  display: "flex",
                  alignItems: "flex-end",
                  justifyContent: "center",
                }}
              >
                <div
                  onClick={(e) => e.stopPropagation()}
                  style={{
                    width: "100%",
                    maxWidth: 460,
                    maxHeight: "86vh",
                    overflowY: "auto",
                    background: "#FFFFFF",
                    borderTopLeftRadius: 22,
                    borderTopRightRadius: 22,
                    padding: "18px 18px calc(24px + max(var(--tp-safe-bottom, 0px), env(safe-area-inset-bottom, 0px)))",
                    display: "flex",
                    flexDirection: "column",
                    gap: 12,
                    boxShadow: "0 -12px 36px rgba(15,23,42,0.16)",
                  }}
                >
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                    <div>
                      <div style={{ fontSize: 15.5, fontWeight: 700, color: "#18181B" }}>
                        {editingMiniAppId ? "编辑小程序" : "添加小程序"}
                      </div>
                      <div style={{ fontSize: 11.5, color: "#71717A", marginTop: 2 }}>
                        {editingMiniAppId
                          ? "修改名称、网址、描述与自动化开关"
                          : "输入名称与 URL，即可在工作台一键打开"}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => setMiniAppModalOpen(false)}
                      style={{
                        width: 28,
                        height: 28,
                        borderRadius: 999,
                        border: "none",
                        background: "#F4F4F5",
                        color: "#52525B",
                        display: "inline-flex",
                        alignItems: "center",
                        justifyContent: "center",
                        cursor: "pointer",
                      }}
                    >
                      <X size={15} />
                    </button>
                  </div>

                  <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                    <span style={{ fontSize: 11, fontWeight: 600, color: "#71717A", paddingLeft: 2 }}>名称</span>
                    <input
                      value={miniAppDraftName}
                      onChange={(e) => setMiniAppDraftName(e.target.value)}
                      placeholder="小程序名称（如：Linear 看板）"
                      style={{
                        height: 40,
                        padding: "0 12px",
                        borderRadius: 11,
                        border: "0.5px solid #E4E4E7",
                        background: "#FAFAFA",
                        fontSize: 13.5,
                        color: "#18181B",
                        outline: "none",
                      }}
                    />
                  </div>

                  <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                    <span style={{ fontSize: 11, fontWeight: 600, color: "#71717A", paddingLeft: 2 }}>网址</span>
                    <input
                      value={miniAppDraftUrl}
                      onChange={(e) => setMiniAppDraftUrl(e.target.value)}
                      placeholder="https://linear.app"
                      style={{
                        height: 40,
                        padding: "0 12px",
                        borderRadius: 11,
                        border: "0.5px solid #E4E4E7",
                        background: "#FAFAFA",
                        fontSize: 13,
                        fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
                        color: "#18181B",
                        outline: "none",
                      }}
                    />
                  </div>

                  <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                    <span style={{ fontSize: 11, fontWeight: 600, color: "#71717A", paddingLeft: 2 }}>描述</span>
                    <input
                      value={miniAppDraftDesc}
                      onChange={(e) => setMiniAppDraftDesc(e.target.value)}
                      placeholder="简短描述（选填）"
                      style={{
                        height: 38,
                        padding: "0 12px",
                        borderRadius: 11,
                        border: "0.5px solid #E4E4E7",
                        background: "#FAFAFA",
                        fontSize: 12.5,
                        color: "#18181B",
                        outline: "none",
                      }}
                    />
                  </div>

                  {/* Associated Automations Toggle Section (when editing) */}
                  {editingMiniAppId && (
                    <div style={{ display: "flex", flexDirection: "column", gap: 6, marginTop: 2 }}>
                      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "0 2px" }}>
                        <span style={{ fontSize: 11, fontWeight: 600, color: "#71717A" }}>
                          关联自动化 ({miniAppDraftAutomations.length})
                        </span>
                      </div>
                      {miniAppDraftAutomations.length === 0 ? (
                        <div
                          style={{
                            padding: "10px 12px",
                            borderRadius: 11,
                            background: "#FAFAFA",
                            border: "0.5px solid #EAEAEF",
                            fontSize: 11.5,
                            color: "#A1A1AA",
                          }}
                        >
                          暂未配置巡检或定时自动化任务
                        </div>
                      ) : (
                        <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                          {miniAppDraftAutomations.map((auto, idx) => {
                            const enabled = auto.enabled !== false;
                            return (
                              <div
                                key={auto.id || idx}
                                style={{
                                  display: "flex",
                                  alignItems: "center",
                                  justifyContent: "space-between",
                                  gap: 10,
                                  padding: "9px 11px",
                                  borderRadius: 11,
                                  background: "#FAFAFA",
                                  border: "0.5px solid #EAEAEF",
                                }}
                              >
                                <div style={{ minWidth: 0, flex: 1 }}>
                                  <div style={{ fontSize: 12.5, fontWeight: 600, color: "#18181B", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                                    {auto.name || `自动化 #${idx + 1}`}
                                  </div>
                                  <div style={{ fontSize: 10.5, color: "#71717A", marginTop: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                                    {auto.schedule || (auto.trigger === "schedule" ? "定时触发" : "手动触发")}
                                  </div>
                                </div>
                                <button
                                  type="button"
                                  onClick={() =>
                                    setMiniAppDraftAutomations((prev) =>
                                      prev.map((item, i) => (i === idx ? { ...item, enabled: !enabled } : item)),
                                    )
                                  }
                                  aria-label={enabled ? "停用自动化" : "启用自动化"}
                                  style={{
                                    width: 34,
                                    height: 19,
                                    borderRadius: 999,
                                    border: "none",
                                    padding: 2,
                                    background: enabled ? "#18181B" : "#E4E4E7",
                                    display: "inline-flex",
                                    alignItems: "center",
                                    justifyContent: enabled ? "flex-end" : "flex-start",
                                    cursor: "pointer",
                                    flexShrink: 0,
                                  }}
                                >
                                  <span style={{ width: 15, height: 15, borderRadius: 999, background: "#FFFFFF", boxShadow: "0 1px 2px rgba(0,0,0,0.16)" }} />
                                </button>
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  )}

                  {miniAppFeedback && (
                    <div style={{ fontSize: 12, color: "#DC2626", padding: "0 2px" }}>{miniAppFeedback}</div>
                  )}

                  <button
                    type="button"
                    disabled={miniAppSubmitting}
                    onClick={() => void handleSaveMiniApp()}
                    className="tp-tap"
                    style={{
                      height: 44,
                      borderRadius: 13,
                      border: "none",
                      background: "#18181B",
                      color: "#FFFFFF",
                      fontSize: 14,
                      fontWeight: 650,
                      cursor: "pointer",
                      opacity: miniAppSubmitting ? 0.6 : 1,
                    }}
                  >
                    {miniAppSubmitting
                      ? editingMiniAppId
                        ? "正在保存…"
                        : "正在添加…"
                      : editingMiniAppId
                        ? "保存更改"
                        : "确认添加"}
                  </button>
                </div>
              </div>
            )}
          </div>,
          <button
            type="button"
            onClick={openCreateMiniAppSheet}
            className="tp-tap"
            style={{
              height: 28,
              padding: "0 10px",
              borderRadius: 999,
              border: "none",
              background: "#18181B",
              color: "#FFFFFF",
              fontSize: 11.5,
              fontWeight: 600,
              display: "inline-flex",
              alignItems: "center",
              gap: 3,
              cursor: "pointer",
            }}
          >
            <Plus size={12} /> 添加
          </button>,
        )}
    </div>
  );
}
