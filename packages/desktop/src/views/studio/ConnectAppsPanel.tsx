import type { ComposioAccountSlot } from "@3pace/shared";
import { Button, Modal, Switch } from "@3pace/ui";
import { Check, ExternalLink, KeyRound, Loader2, Mail, Pencil, Plug, Plus, RefreshCw, Search, Trash2, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { desktopApi } from "../../lib/api.ts";
import {
  type ComposioAppItem,
  type ComposioStatusResponse,
  composioApi,
  createInitialComposioStatus,
} from "../../lib/composio-api.ts";
import { useAppState } from "../../state/AppStateContext.tsx";
import { PublicMcpServerCard } from "../../components/settings/PublicMcpServerCard.tsx";
import { BrandLogo } from "./BrandLogo.tsx";

const API_ORIGIN =
  typeof window !== "undefined" && window.location.protocol === "file:" ? "http://127.0.0.1:19300" : "";

interface DirectAppAccountSummary {
  id?: string;
  email: string;
  provider: string;
  label?: string;
  imapHost?: string;
}

interface DirectAppItem {
  slug: string;
  name: string;
  subtitle: string;
  description: string;
  authKind: "token" | "imap";
  iconSlug: string;
  tokenPlaceholder?: string;
  tokenHelpUrl?: string;
  tokenHelpHint?: string;
  connected: boolean;
  source: "token" | "cli" | "imap" | null;
  accountLabel: string | null;
  tokenHint: string | null;
  avatarUrl?: string | null;
  verifiedAt: number | null;
  canDisconnect: boolean;
  accounts?: DirectAppAccountSummary[];
  gmailConnected?: boolean;
  gmailAccounts?: DirectAppAccountSummary[];
}

type MailProviderId = "gmail" | "outlook" | "icloud" | "qq" | "163" | "custom";

interface MailProviderPreset {
  id: MailProviderId;
  providerKey: MailProviderId;
  label: string;
  cardTitle: string;
  subtitle: string;
  iconSlug?: string;
  imapHost: string;
  imapPort: number;
  imapTls: "SSL/TLS" | "STARTTLS";
  smtpHost: string;
  smtpPort: number;
  smtpTls: "SSL/TLS" | "STARTTLS";
  placeholder: string;
  hint: string;
  helpUrl?: string;
}

const MAIL_PROVIDER_PRESETS: readonly MailProviderPreset[] = [
  {
    id: "gmail",
    providerKey: "gmail",
    label: "Gmail",
    cardTitle: "Gmail",
    subtitle: "Google 邮箱直连 · OAuth / 应用专用密码",
    iconSlug: "gmail",
    imapHost: "imap.gmail.com",
    imapPort: 993,
    imapTls: "SSL/TLS",
    smtpHost: "smtp.gmail.com",
    smtpPort: 465,
    smtpTls: "SSL/TLS",
    placeholder: "name@gmail.com",
    hint: "需开启 Google 两步验证并生成 16 位应用专用密码 (App Password)",
    helpUrl: "https://support.google.com/accounts/answer/185833",
  },
  {
    id: "outlook",
    providerKey: "outlook",
    label: "Outlook",
    cardTitle: "Outlook",
    subtitle: "Microsoft 365 / Outlook 邮箱直连",
    iconSlug: "outlook",
    imapHost: "outlook.office365.com",
    imapPort: 993,
    imapTls: "SSL/TLS",
    smtpHost: "smtp.office365.com",
    smtpPort: 587,
    smtpTls: "STARTTLS",
    placeholder: "name@outlook.com",
    hint: "支持 Outlook.com / Microsoft 365 账号密码或应用密码",
    helpUrl: "https://support.microsoft.com/zh-cn/account-billing/5896ed9b-4263-e681-128a-a6f2979a7944",
  },
  {
    id: "icloud",
    providerKey: "icloud",
    label: "iCloud",
    cardTitle: "iCloud 邮箱",
    subtitle: "Apple iCloud 邮件直连 · 应用专用密码",
    iconSlug: "icloud",
    imapHost: "imap.mail.me.com",
    imapPort: 993,
    imapTls: "SSL/TLS",
    smtpHost: "smtp.mail.me.com",
    smtpPort: 587,
    smtpTls: "STARTTLS",
    placeholder: "name@icloud.com",
    hint: "前往 appleid.apple.com → 登录与安全 → 生成 App 专用密码",
    helpUrl: "https://support.apple.com/zh-cn/102654",
  },
  {
    id: "qq",
    providerKey: "qq",
    label: "QQ 邮箱",
    cardTitle: "QQ 邮箱",
    subtitle: "QQ / 腾讯邮箱直连 · 授权码登录",
    iconSlug: "qq",
    imapHost: "imap.qq.com",
    imapPort: 993,
    imapTls: "SSL/TLS",
    smtpHost: "smtp.qq.com",
    smtpPort: 465,
    smtpTls: "SSL/TLS",
    placeholder: "123456@qq.com",
    hint: "QQ 邮箱设置 → 账户 → 开启 POP3/IMAP 并生成 16 位授权码",
    helpUrl: "https://service.mail.qq.com/detail/0/75",
  },
  {
    id: "163",
    providerKey: "163",
    label: "网易 163",
    cardTitle: "网易 163 邮箱",
    subtitle: "163 / 126 邮箱直连 · 授权码登录",
    imapHost: "imap.163.com",
    imapPort: 993,
    imapTls: "SSL/TLS",
    smtpHost: "smtp.163.com",
    smtpPort: 465,
    smtpTls: "SSL/TLS",
    placeholder: "name@163.com",
    hint: "163 邮箱设置 → POP3/SMTP/IMAP → 开启并获取客户端授权密码",
    helpUrl: "https://help.mail.163.com/faqDetail.do?code=d7a5dc8471cd0c0e8b4b8f4f8e49998b374173cfe9171305fa1ce630d7f67ac2a5feb28b66796d3b",
  },
  {
    id: "custom",
    providerKey: "custom",
    label: "自定义",
    cardTitle: "自定义企业邮箱",
    subtitle: "飞书 / 腾讯 / 阿里 / Zoho 等任意 IMAP / SMTP",
    imapHost: "",
    imapPort: 993,
    imapTls: "SSL/TLS",
    smtpHost: "",
    smtpPort: 465,
    smtpTls: "SSL/TLS",
    placeholder: "name@company.com",
    hint: "填写企业邮箱或自建邮局的 IMAP / SMTP 服务器地址与端口",
  },
];

function classifyMailProvider(acc: DirectAppAccountSummary): MailProviderId {
  const provider = String(acc.provider ?? "").trim().toLowerCase();
  const email = String(acc.email ?? "").trim().toLowerCase();
  const domain = email.includes("@") ? email.slice(email.lastIndexOf("@") + 1) : "";
  const host = String(acc.imapHost ?? "").trim().toLowerCase();

  if (
    provider === "gmail" ||
    provider === "google" ||
    provider === "composio_gmail" ||
    domain === "gmail.com" ||
    domain === "googlemail.com" ||
    host.includes("imap.gmail.com")
  ) {
    return "gmail";
  }

  if (
    provider === "outlook" ||
    provider === "microsoft" ||
    provider === "office365" ||
    domain === "outlook.com" ||
    domain.startsWith("outlook.") ||
    domain === "hotmail.com" ||
    domain.startsWith("hotmail.") ||
    domain === "live.com" ||
    domain.startsWith("live.") ||
    domain === "msn.com" ||
    host.includes("office365.com") ||
    host.includes("outlook.")
  ) {
    return "outlook";
  }

  if (
    provider === "icloud" ||
    provider === "apple" ||
    domain === "icloud.com" ||
    domain === "me.com" ||
    domain === "mac.com" ||
    host.includes("mail.me.com")
  ) {
    return "icloud";
  }

  if (
    provider === "qq" ||
    domain === "qq.com" ||
    domain === "vip.qq.com" ||
    domain === "foxmail.com" ||
    host.includes("imap.qq.com")
  ) {
    return "qq";
  }

  if (
    provider === "163" ||
    provider === "126" ||
    provider === "netease" ||
    domain === "163.com" ||
    domain === "126.com" ||
    domain === "yeah.net" ||
    host.includes("imap.163.com") ||
    host.includes("imap.126.com")
  ) {
    return "163";
  }

  return "custom";
}

function renderMailProviderIcon(preset: MailProviderPreset) {
  if (preset.iconSlug) {
    return <BrandLogo slug={preset.iconSlug} name={preset.cardTitle} />;
  }
  return (
    <div
      className="flex shrink-0 items-center justify-center"
      style={{
        width: 32,
        height: 32,
        borderRadius: 9,
        background: "#ffffff",
        border: "0.5px solid var(--edge-hairline)",
        boxShadow: "0 1px 2px rgba(13, 13, 13, 0.04)",
      }}
      title={preset.cardTitle}
    >
      {preset.id === "163" ? (
        <span
          className="font-mono-code"
          style={{
            fontSize: 10.5,
            fontWeight: 650,
            letterSpacing: "-0.04em",
            color: "#D43C33",
          }}
        >
          163
        </span>
      ) : (
        <Mail size={16} strokeWidth={1.75} style={{ color: "var(--ink-secondary)" }} />
      )}
    </div>
  );
}

const LOCAL_APPLE_APP_SLUGS = new Set([
  "apple_mail",
  "apple_calendar",
  "apple_notes",
  "apple_reminders",
]);

const BASE_CATEGORIES: readonly string[] = [
  "谷歌套件",
  "办公协作",
  "研发设计",
  "社交消息",
  "商业财务",
  "苹果与本地",
  "数据与云",
];

type NormalizedComposioSlot = {
  id: string;
  appSlug: string;
  label: string;
  status: "connected" | "pending" | "disconnected";
};

function normalizeAppAccountSlots(app: ComposioAppItem): NormalizedComposioSlot[] {
  const rawList = Array.isArray(app.accounts) ? app.accounts : [];
  const out: NormalizedComposioSlot[] = [];
  for (const raw of rawList) {
    const slot = raw as Partial<ComposioAccountSlot> & { id?: string; alias?: string; status?: string };
    const id = String(slot.id ?? "").trim();
    if (!id) continue;
    const lower = String(slot.status ?? "").trim().toLowerCase();
    const status: NormalizedComposioSlot["status"] =
      lower === "connected" || lower === "active"
        ? "connected"
        : lower === "pending" || lower === "initiated" || lower === "initializing"
          ? "pending"
          : "disconnected";
    if (status === "disconnected") continue;
    const label = String(slot.label ?? slot.alias ?? "").trim() || "默认账号";
    out.push({
      id,
      appSlug: slot.appSlug || app.slug,
      label,
      status,
    });
  }
  return out;
}

const QUICK_ACCOUNT_LABELS = ["工作", "个人", "测试"] as const;

const COMPOSIO_ROUTER_MCP_ID = "mcp_composio_router";
const EXCLUDED_IM_PLUGIN_SLUG_RE = /^(?:feishu|lark)(?:[_-].*)?$|^larksuite$/i;

function isExcludedImPluginApp(app: ComposioAppItem): boolean {
  const slug = String(app.slug ?? "").trim().toLowerCase();
  if (EXCLUDED_IM_PLUGIN_SLUG_RE.test(slug)) return true;
  const name = String(app.name ?? "").trim().toLowerCase();
  return name === "feishu" || name === "lark" || name.startsWith("飞书");
}

function openExternalUrl(url: string): void {
  const bridge = (window as Window & { threePace?: { openExternal?: (u: string) => unknown } }).threePace;
  if (bridge?.openExternal) {
    void bridge.openExternal(url);
    return;
  }
  window.open(url, "_blank", "noopener,noreferrer");
}

export function ConnectAppsPanel() {
  const { snapshot, refreshSnapshot } = useAppState();
  const [status, setStatus] = useState<ComposioStatusResponse>(() => createInitialComposioStatus());
  const [refreshing, setRefreshing] = useState(false);

  const [editingKey, setEditingKey] = useState(false);
  const [apiKeyInput, setApiKeyInput] = useState("");
  const [savingKey, setSavingKey] = useState(false);
  const [keyHighlight, setKeyHighlight] = useState(false);
  const [keyPromptHint, setKeyPromptHint] = useState<string | null>(null);
  const keyInputRef = useRef<HTMLInputElement | null>(null);

  const [query, setQuery] = useState("");
  const [activeFilter, setActiveFilter] = useState<string>("全部");

  const [busySlug, setBusySlug] = useState<string | null>(null);
  const [busySlotId, setBusySlotId] = useState<string | null>(null);
  const [authorizingUrls, setAuthorizingUrls] = useState<Record<string, string>>({});
  const [actionError, setActionError] = useState<string | null>(null);

  // Inline rename for a Composio account slot
  const [editingSlotId, setEditingSlotId] = useState<string | null>(null);
  const [editingSlotLabel, setEditingSlotLabel] = useState("");

  // Inline "+ 添加账号" form for an app
  const [addingAccountSlug, setAddingAccountSlug] = useState<string | null>(null);
  const [newAccountLabel, setNewAccountLabel] = useState("");

  const [customOpen, setCustomOpen] = useState(false);
  const [customName, setCustomName] = useState("");
  const [customCmd, setCustomCmd] = useState("");
  const [customBusy, setCustomBusy] = useState(false);

  // Native Direct Apps (原生直连 · 零中转) state
  const [directApps, setDirectApps] = useState<DirectAppItem[]>([]);
  const [directLoading, setDirectLoading] = useState(false);
  const [directBusySlug, setDirectBusySlug] = useState<string | null>(null);
  const [directModalApp, setDirectModalApp] = useState<DirectAppItem | null>(null);
  const [directTokenInput, setDirectTokenInput] = useState("");
  const [directLabelInput, setDirectLabelInput] = useState("");
  const [directModalError, setDirectModalError] = useState<string | null>(null);
  const [directSubmitting, setDirectSubmitting] = useState(false);

  // Native Mail IMAP/SMTP Quick-Bind Modal state
  const [mailModalOpen, setMailModalOpen] = useState(false);
  const [mailProvider, setMailProvider] = useState<MailProviderId>("gmail");
  const [mailEmail, setMailEmail] = useState("");
  const [mailPassword, setMailPassword] = useState("");
  const [mailLabel, setMailLabel] = useState("");
  const [mailImapHost, setMailImapHost] = useState("imap.gmail.com");
  const [mailImapPort, setMailImapPort] = useState("993");
  const [mailSmtpHost, setMailSmtpHost] = useState("smtp.gmail.com");
  const [mailSmtpPort, setMailSmtpPort] = useState("465");
  const [mailSubmitting, setMailSubmitting] = useState(false);
  const [mailError, setMailError] = useState<string | null>(null);
  const [mailNotice, setMailNotice] = useState<string | null>(null);
  const [mailDeletingId, setMailDeletingId] = useState<string | null>(null);
  const [mailAdvancedOpen, setMailAdvancedOpen] = useState(false);

  const applyMailPreset = (presetId: MailProviderId) => {
    const preset = MAIL_PROVIDER_PRESETS.find((p) => p.id === presetId) ?? MAIL_PROVIDER_PRESETS[0]!;
    setMailProvider(preset.id);
    setMailImapHost(preset.imapHost);
    setMailImapPort(String(preset.imapPort));
    setMailSmtpHost(preset.smtpHost);
    setMailSmtpPort(String(preset.smtpPort));
    setMailError(null);
  };

  const openMailConfigModal = (presetId: MailProviderId = "gmail") => {
    applyMailPreset(presetId);
    setMailEmail("");
    setMailPassword("");
    setMailLabel("");
    setMailError(null);
    setMailAdvancedOpen(false);
    setMailModalOpen(true);
  };

  const handleSubmitMailAccount = async () => {
    if (mailSubmitting) return;
    const email = mailEmail.trim();
    const password = mailPassword.trim();
    const imapHost = mailImapHost.trim();
    if (!email || !password || !imapHost) {
      setMailError("请填写邮箱地址、授权码/密码和 IMAP 服务器地址");
      return;
    }
    setMailSubmitting(true);
    setMailError(null);
    try {
      const res = await fetch(`${API_ORIGIN}/api/mail-hub/accounts`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          provider: mailProvider,
          label: mailLabel.trim() || email,
          email,
          password,
          imapHost,
          imapPort: Number(mailImapPort) || 993,
          smtpHost: mailSmtpHost.trim() || imapHost.replace(/^imap\./i, "smtp."),
          smtpPort: Number(mailSmtpPort) || 465,
        }),
      });
      const data = (await res.json().catch(() => null)) as
        | { ok?: boolean; fetchedCount?: number; error?: string }
        | null;
      if (!res.ok || !data?.ok) {
        setMailError(data?.error ?? `邮箱验证失败 (HTTP ${res.status})`);
        return;
      }
      setMailModalOpen(false);
      setMailPassword("");
      setMailNotice(
        `已直连 ${email}${typeof data.fetchedCount === "number" ? `（已同步 ${data.fetchedCount} 封邮件）` : ""}`,
      );
      await loadDirectApps(true);
    } catch {
      setMailError("无法连接本机服务，请稍后重试");
    } finally {
      setMailSubmitting(false);
    }
  };

  const handleDeleteMailAccount = async (acc: DirectAppAccountSummary) => {
    if (!acc.id || mailDeletingId) return;
    setMailDeletingId(acc.id);
    setActionError(null);
    try {
      const res = await fetch(`${API_ORIGIN}/api/mail-hub/accounts/${encodeURIComponent(acc.id)}`, {
        method: "DELETE",
      });
      if (!res.ok) {
        setActionError(`解绑 ${acc.email} 失败 (HTTP ${res.status})`);
        return;
      }
      await loadDirectApps(true);
    } catch {
      setActionError(`解绑 ${acc.email} 失败，无法连接本机服务`);
    } finally {
      setMailDeletingId(null);
    }
  };

  const loadDirectApps = useCallback(async (silent = false) => {
    if (!silent) setDirectLoading(true);
    try {
      const res = await fetch(`${API_ORIGIN}/api/direct-apps`);
      if (!res.ok) return;
      const data = (await res.json().catch(() => null)) as { ok?: boolean; apps?: DirectAppItem[] } | null;
      if (data?.ok && Array.isArray(data.apps)) {
        setDirectApps(data.apps);
      }
    } catch {
      // Ignore transient local server connection error
    } finally {
      if (!silent) setDirectLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadDirectApps(false);
  }, [loadDirectApps]);

  const openDirectConnectModal = (app: DirectAppItem) => {
    setDirectModalApp(app);
    setDirectTokenInput("");
    setDirectLabelInput("");
    setDirectModalError(null);
  };

  const handleSubmitDirectConnect = async () => {
    if (!directModalApp || directSubmitting) return;
    const token = directTokenInput.trim();
    if (!token) {
      setDirectModalError("请先粘贴 API Token / Key");
      return;
    }
    setDirectSubmitting(true);
    setDirectModalError(null);
    try {
      const res = await fetch(`${API_ORIGIN}/api/direct-apps/${encodeURIComponent(directModalApp.slug)}/connect`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          token,
          ...(directLabelInput.trim() ? { label: directLabelInput.trim() } : {}),
        }),
      });
      const data = (await res.json().catch(() => null)) as
        | { ok?: boolean; app?: DirectAppItem; error?: string }
        | null;
      if (!res.ok || !data?.ok) {
        setDirectModalError(data?.error ?? `验证失败 (HTTP ${res.status})`);
        return;
      }
      if (data.app) {
        setDirectApps((prev) => prev.map((item) => (item.slug === data.app!.slug ? data.app! : item)));
      } else {
        await loadDirectApps(true);
      }
      setDirectModalApp(null);
      setDirectTokenInput("");
      setDirectLabelInput("");
      setDirectModalError(null);
    } catch {
      setDirectModalError("无法连接本机服务，请稍后重试");
    } finally {
      setDirectSubmitting(false);
    }
  };

  const handleDisconnectDirectApp = async (app: DirectAppItem) => {
    setDirectBusySlug(app.slug);
    setActionError(null);
    try {
      const res = await fetch(`${API_ORIGIN}/api/direct-apps/${encodeURIComponent(app.slug)}`, {
        method: "DELETE",
      });
      const data = (await res.json().catch(() => null)) as
        | { ok?: boolean; app?: DirectAppItem; error?: string }
        | null;
      if (!res.ok || !data?.ok) {
        setActionError(data?.error ?? `断开 ${app.name} 原生直连失败`);
        return;
      }
      if (data.app) {
        setDirectApps((prev) => prev.map((item) => (item.slug === data.app!.slug ? data.app! : item)));
      } else {
        await loadDirectApps(true);
      }
    } catch {
      setActionError(`断开 ${app.name} 失败，无法连接本机服务`);
    } finally {
      setDirectBusySlug(null);
    }
  };

  const mailNativeApp = useMemo(
    () => directApps.find((a) => a.authKind === "imap" || a.slug === "mail_native") ?? null,
    [directApps],
  );

  const nonMailDirectApps = useMemo(
    () => directApps.filter((a) => a.authKind !== "imap" && a.slug !== "mail_native"),
    [directApps],
  );

  const mailAccountsByProvider = useMemo(() => {
    const grouped: Record<MailProviderId, DirectAppAccountSummary[]> = {
      gmail: [],
      outlook: [],
      icloud: [],
      qq: [],
      "163": [],
      custom: [],
    };
    const mailHubAccounts = Array.isArray(mailNativeApp?.accounts) ? mailNativeApp.accounts : [];
    for (const acc of mailHubAccounts) {
      const bucket = classifyMailProvider(acc);
      grouped[bucket].push(acc);
    }

    return grouped;
  }, [mailNativeApp]);

  const directConnectedCount = useMemo(() => {
    const connectedMailProviders = MAIL_PROVIDER_PRESETS.filter(
      (preset) => mailAccountsByProvider[preset.id].length > 0,
    ).length;
    const connectedNonMail = nonMailDirectApps.filter((a) => a.connected).length;
    return connectedMailProviders + connectedNonMail;
  }, [mailAccountsByProvider, nonMailDirectApps]);

  const directTotalCount = MAIL_PROVIDER_PRESETS.length + nonMailDirectApps.length;

  const loadStatus = useCallback(
    async (silent = false) => {
      if (!silent) setRefreshing(true);
      try {
        const next = await composioApi.fetchStatus();
        setStatus(next);
        setAuthorizingUrls((prev) => {
          const prevKeys = Object.keys(prev);
          if (prevKeys.length === 0) return prev;
          let changed = false;
          const updated: Record<string, string> = {};
          for (const slug of prevKeys) {
            const matched = next.apps.find((a) => a.slug === slug);
            if (matched?.connected) {
              changed = true;
            } else if (prev[slug]) {
              updated[slug] = prev[slug]!;
            }
          }
          if (changed) {
            void refreshSnapshot();
            return updated;
          }
          return prev;
        });
      } finally {
        if (!silent) setRefreshing(false);
      }
    },
    [refreshSnapshot],
  );

  useEffect(() => {
    void loadStatus(false);
  }, [loadStatus]);

  const hasAuthorizingApps = useMemo(
    () => Object.keys(authorizingUrls).length > 0 || status.apps.some((a) => a.pending),
    [authorizingUrls, status.apps],
  );

  useEffect(() => {
    if (!hasAuthorizingApps) return;
    const timer = window.setInterval(() => {
      void loadStatus(true);
    }, 3000);
    const handleFocus = () => {
      void loadStatus(true);
    };
    window.addEventListener("focus", handleFocus);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", handleFocus);
    };
  }, [hasAuthorizingApps, loadStatus]);

  const focusKeySetupBanner = (appName: string) => {
    setEditingKey(true);
    setKeyHighlight(true);
    setKeyPromptHint(`请先填入 Composio API Key，保存后即可一键浏览器授权连接 ${appName}`);
    window.requestAnimationFrame(() => {
      keyInputRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
      keyInputRef.current?.focus();
    });
    window.setTimeout(() => setKeyHighlight(false), 2200);
  };

  const handleSaveApiKey = async () => {
    const trimmed = apiKeyInput.trim();
    if (!trimmed) {
      keyInputRef.current?.focus();
      return;
    }
    setSavingKey(true);
    setActionError(null);
    try {
      const next = await composioApi.saveConfig({ apiKey: trimmed });
      if (!next.ok) {
        setActionError(next.error ?? "保存密钥失败");
        return;
      }
      setStatus(next);
      setApiKeyInput("");
      setEditingKey(false);
      setKeyPromptHint(null);
      await refreshSnapshot();
    } finally {
      setSavingKey(false);
    }
  };

  const handleClearApiKey = async () => {
    setSavingKey(true);
    setActionError(null);
    try {
      const next = await composioApi.saveConfig({ clear: true });
      setStatus(next);
      setAuthorizingUrls({});
      setEditingKey(false);
      setApiKeyInput("");
      await refreshSnapshot();
    } finally {
      setSavingKey(false);
    }
  };

  const handleConnectApp = async (app: ComposioAppItem, opts?: { label?: string; createNewAccount?: boolean }) => {
    const isLocalAppleApp = LOCAL_APPLE_APP_SLUGS.has(app.slug);
    if (!status.configured && !isLocalAppleApp) {
      focusKeySetupBanner(app.name);
      return;
    }
    setBusySlug(app.slug);
    setActionError(null);
    try {
      const cleanLabel = opts?.label?.trim() || undefined;
      const res = await desktopApi.connectComposioAccount({
        appSlug: app.slug,
        ...(cleanLabel ? { label: cleanLabel } : {}),
        ...(opts?.createNewAccount ? { createNewAccount: true } : {}),
      });
      if (!res.ok) {
        setActionError(res.error ?? `无法连接 ${app.name}`);
        return;
      }
      if (res.redirectUrl) {
        setAuthorizingUrls((prev) => ({ ...prev, [app.slug]: res.redirectUrl! }));
        openExternalUrl(res.redirectUrl);
      } else if (!isLocalAppleApp) {
        setActionError(res.error ?? `无法获取 ${app.name} 的授权链接`);
        return;
      }
      setAddingAccountSlug(null);
      setNewAccountLabel("");
      await loadStatus(true);
      await refreshSnapshot();
    } finally {
      setBusySlug(null);
    }
  };

  const handleSaveSlotLabel = async (slotId: string) => {
    const nextLabel = editingSlotLabel.trim();
    if (!nextLabel) {
      setEditingSlotId(null);
      return;
    }
    setBusySlotId(slotId);
    setActionError(null);
    try {
      const res = await desktopApi.updateComposioAccountLabel(slotId, nextLabel);
      if (!res.ok) {
        setActionError(res.error ?? "更新账号备注失败");
        return;
      }
      setEditingSlotId(null);
      setEditingSlotLabel("");
      await loadStatus(true);
      await refreshSnapshot();
    } finally {
      setBusySlotId(null);
    }
  };

  const handleDeleteAccountSlot = async (app: ComposioAppItem, slotId: string) => {
    setBusySlotId(slotId);
    setActionError(null);
    try {
      const res = await desktopApi.deleteComposioAccountSlot(slotId);
      if (!res.ok) {
        setActionError(res.error ?? `断开 ${app.name} 账号失败`);
        return;
      }
      await loadStatus(true);
      await refreshSnapshot();
    } finally {
      setBusySlotId(null);
    }
  };

  const handleReopenAuth = async (app: ComposioAppItem) => {
    const cachedUrl = authorizingUrls[app.slug];
    if (cachedUrl) {
      openExternalUrl(cachedUrl);
      return;
    }
    await handleConnectApp(app);
  };

  const handleDisconnectApp = async (app: ComposioAppItem) => {
    setBusySlug(app.slug);
    setActionError(null);
    try {
      const res = await composioApi.disconnect(app.slug);
      if (!res.ok) {
        setActionError(res.error ?? `断开 ${app.name} 失败`);
        return;
      }
      setAuthorizingUrls((prev) => {
        const copy = { ...prev };
        delete copy[app.slug];
        return copy;
      });
      await loadStatus(true);
      await refreshSnapshot();
    } finally {
      setBusySlug(null);
    }
  };

  const [editingMcpId, setEditingMcpId] = useState<string | null>(null);
  const [customError, setCustomError] = useState<string | null>(null);

  const openCreateMcpModal = () => {
    setEditingMcpId(null);
    setCustomName("");
    setCustomCmd("");
    setCustomError(null);
    setCustomOpen(true);
  };

  const openEditMcpModal = (mcp: { id: string; name: string; commandOrUrl: string }) => {
    setEditingMcpId(mcp.id);
    setCustomName(mcp.name);
    setCustomCmd(mcp.commandOrUrl);
    setCustomError(null);
    setCustomOpen(true);
  };

  const handleSaveCustomMcp = async () => {
    if (!customName.trim() || !customCmd.trim() || customBusy) return;
    setCustomBusy(true);
    setCustomError(null);
    try {
      const transport = customCmd.trim().startsWith("http") ? "http" : "stdio";
      const ok = editingMcpId
        ? await desktopApi.patchMcpServer(editingMcpId, {
            name: customName.trim(),
            transport,
            commandOrUrl: customCmd.trim(),
          })
        : await desktopApi.createMcpServer({
            name: customName.trim(),
            transport,
            commandOrUrl: customCmd.trim(),
            enabled: true,
            toolCount: 4,
          });
      if (!ok) {
        setCustomError(editingMcpId ? "更新 MCP 服务失败，请检查本机服务连接" : "添加 MCP 服务失败，请检查本机服务连接");
        return;
      }
      await refreshSnapshot();
      setCustomOpen(false);
      setEditingMcpId(null);
      setCustomName("");
      setCustomCmd("");
    } finally {
      setCustomBusy(false);
    }
  };

  const handleDeleteCustomMcp = async (mcp: { id: string; name: string }) => {
    if (!window.confirm(`确定删除自定义 MCP 服务「${mcp.name}」吗？`)) return;
    setActionError(null);
    try {
      const res = await fetch(`${API_ORIGIN}/api/mcp-servers/${encodeURIComponent(mcp.id)}`, {
        method: "DELETE",
      });
      if (!res.ok) {
        const data = (await res.json().catch(() => null)) as { error?: string } | null;
        setActionError(data?.error ?? `删除 MCP 服务失败 (HTTP ${res.status})`);
        return;
      }
      await refreshSnapshot();
    } catch {
      setActionError("删除 MCP 服务失败，无法连接本机服务");
    }
  };

  const visibleApps = useMemo(
    () => status.apps.filter((app) => !isExcludedImPluginApp(app)),
    [status.apps],
  );

  const connectedCount = useMemo(
    () => visibleApps.filter((a) => a.connected).length,
    [visibleApps],
  );

  const filterTabs = useMemo(() => {
    const presentCategories = new Set<string>(
      visibleApps.map((a) => String(a.category || "").trim()).filter(Boolean),
    );
    const ordered: string[] = ["全部", "已连接"];
    for (const cat of BASE_CATEGORIES) {
      if (presentCategories.has(cat)) {
        ordered.push(cat);
      }
    }
    for (const cat of presentCategories) {
      if (!ordered.includes(cat)) {
        ordered.push(cat);
      }
    }
    return ordered;
  }, [visibleApps]);

  const filteredApps = useMemo(() => {
    const q = query.trim().toLowerCase();
    return visibleApps.filter((app) => {
      const appCategory = String(app.category || "");
      if (activeFilter === "已连接" && !app.connected) return false;
      if (activeFilter !== "全部" && activeFilter !== "已连接" && appCategory !== activeFilter) {
        return false;
      }
      if (!q) return true;
      return (
        app.name.toLowerCase().includes(q) ||
        app.slug.toLowerCase().includes(q) ||
        app.description.toLowerCase().includes(q) ||
        appCategory.toLowerCase().includes(q)
      );
    });
  }, [visibleApps, activeFilter, query]);

  const groupedSections = useMemo(() => {
    const byCat = new Map<string, ComposioAppItem[]>();
    for (const app of filteredApps) {
      const cat = String(app.category || "其他应用").trim() || "其他应用";
      const list = byCat.get(cat);
      if (list) list.push(app);
      else byCat.set(cat, [app]);
    }
    const ordered: Array<{ category: string; items: ComposioAppItem[] }> = [];
    for (const cat of BASE_CATEGORIES) {
      const items = byCat.get(cat);
      if (items && items.length > 0) {
        ordered.push({ category: cat, items });
        byCat.delete(cat);
      }
    }
    for (const [cat, items] of byCat.entries()) {
      if (items.length > 0) {
        ordered.push({ category: cat, items });
      }
    }
    return ordered;
  }, [filteredApps]);

  const customServers = useMemo(
    () => snapshot.mcpServers.filter((m) => m.id !== COMPOSIO_ROUTER_MCP_ID),
    [snapshot.mcpServers],
  );

  const activeMailPreset = useMemo(
    () => MAIL_PROVIDER_PRESETS.find((p) => p.id === mailProvider) ?? MAIL_PROVIDER_PRESETS[0]!,
    [mailProvider],
  );

  const showKeySetup = !status.configured || editingKey;
  const visibleError = actionError ?? status.error ?? null;
  const totalCatalogCount = visibleApps.length || 86;

  return (
    <div className="mx-auto flex w-full max-w-[960px] flex-col gap-6 pt-2">
      {/* Native Direct Apps Section */}
      <section className="flex flex-col gap-3">
        <div
          className="flex flex-wrap items-center justify-between gap-2 pb-2"
          style={{ borderBottom: "0.5px solid var(--edge-hairline)" }}
        >
          <div className="flex min-w-0 flex-col gap-0.5">
            <div className="flex items-baseline gap-2">
              <h2
                className="m-0 font-medium"
                style={{ fontSize: 13.5, fontWeight: 600, color: "var(--ink-primary)" }}
              >
                原生直连
              </h2>
              <span className="tp-tabular" style={{ fontSize: 11.5, color: "var(--ink-muted)" }}>
                已连接 {directConnectedCount} / {directTotalCount}
              </span>
            </div>
            <p className="m-0" style={{ fontSize: 11.5, color: "var(--ink-tertiary)" }}>
              凭证仅保存在本机 0600 权限文件中，直连官方 API 或本机协议，无需第三方云中转
            </p>
          </div>
          <div className="flex items-center gap-2">
            {mailNotice ? (
              <span style={{ fontSize: 11.5, color: "var(--status-online)", fontWeight: 500 }}>
                {mailNotice}
              </span>
            ) : null}
            <Button size="xs" variant="ghost" disabled={directLoading} onClick={() => void loadDirectApps(false)}>
              <RefreshCw size={11.5} className={directLoading ? "animate-spin" : ""} />
              刷新状态
            </Button>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
          {MAIL_PROVIDER_PRESETS.map((preset) => {
            const providerAccounts = mailAccountsByProvider[preset.id];
            const isConnected = providerAccounts.length > 0;
            const primarySubtitle = isConnected
              ? `${providerAccounts[0]!.email}${providerAccounts.length > 1 ? ` 等 ${providerAccounts.length} 个账号` : ""}`
              : preset.subtitle;

            return (
              <div
                key={`mail-provider-${preset.providerKey}`}
                role="button"
                tabIndex={0}
                onClick={() => openMailConfigModal(preset.id)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    openMailConfigModal(preset.id);
                  }
                }}
                className="flex items-center justify-between gap-3 rounded-[12px] px-3.5 py-2.5 transition-colors hover:bg-[var(--bg-hover)] cursor-pointer"
                style={{
                  background: "var(--bg-elevated)",
                  border: "0.5px solid var(--edge-hairline)",
                }}
              >
                <div className="flex min-w-0 flex-1 items-center gap-3">
                  {renderMailProviderIcon(preset)}
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span
                        className="truncate font-medium"
                        style={{ fontSize: 13.5, fontWeight: 500, color: "var(--ink-primary)" }}
                      >
                        {preset.cardTitle}
                      </span>
                      <span
                        className="shrink-0"
                        style={{ fontSize: 10.5, fontWeight: 450, color: "var(--ink-muted)" }}
                      >
                        直连
                      </span>
                      {isConnected ? (
                        <span
                          className="tp-tabular inline-flex shrink-0 items-center gap-1"
                          style={{ fontSize: 11, fontWeight: 450, color: "var(--ink-tertiary)" }}
                        >
                          <span
                            className="h-1.5 w-1.5 rounded-full"
                            style={{ background: "var(--status-online)" }}
                          />
                          已连接 · {providerAccounts.length}
                        </span>
                      ) : null}
                    </div>
                    <div
                      className="mt-0.5 truncate"
                      title={primarySubtitle}
                      style={{ fontSize: 12, color: "var(--ink-tertiary)" }}
                    >
                      {primarySubtitle}
                    </div>
                  </div>
                </div>

                <div className="flex shrink-0 items-center gap-1.5">
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      openMailConfigModal(preset.id);
                    }}
                    className="tp-press inline-flex h-[27px] items-center justify-center rounded-full px-3 font-medium transition-colors hover:bg-[var(--bg-raised)] cursor-pointer"
                    style={{
                      background: "var(--bg-subtle)",
                      border: "0.5px solid var(--edge-hairline)",
                      color: "var(--ink-primary)",
                      fontSize: 12,
                      fontWeight: 500,
                    }}
                  >
                    {isConnected ? "管理" : "配置"}
                  </button>
                </div>
              </div>
            );
          })}

          {nonMailDirectApps.map((app) => {
            const isBusy = directBusySlug === app.slug;
            const primarySubtitle =
              app.connected && app.accountLabel
                ? app.tokenHint
                  ? `${app.accountLabel} · ${app.tokenHint}`
                  : app.accountLabel
                : app.description;

            return (
              <div
                key={app.slug}
                className="flex items-center justify-between gap-3 rounded-[12px] px-3.5 py-2.5 transition-colors hover:bg-[var(--bg-hover)]"
                style={{
                  background: "var(--bg-elevated)",
                  border: "0.5px solid var(--edge-hairline)",
                }}
              >
                <div className="flex min-w-0 flex-1 items-center gap-3">
                  <BrandLogo slug={app.iconSlug} name={app.name} />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span
                        className="truncate font-medium"
                        style={{ fontSize: 13.5, fontWeight: 500, color: "var(--ink-primary)" }}
                      >
                        {app.name}
                      </span>
                      <span
                        className="shrink-0"
                        style={{ fontSize: 10.5, fontWeight: 450, color: "var(--ink-muted)" }}
                      >
                        直连
                      </span>
                      {app.connected ? (
                        <span
                          className="inline-flex shrink-0 items-center gap-1"
                          style={{ fontSize: 11, fontWeight: 450, color: "var(--ink-tertiary)" }}
                        >
                          <span
                            className="h-1.5 w-1.5 rounded-full"
                            style={{ background: "var(--status-online)" }}
                          />
                          已连接
                        </span>
                      ) : null}
                    </div>
                    <div
                      className="mt-0.5 truncate"
                      title={primarySubtitle}
                      style={{ fontSize: 12, color: "var(--ink-tertiary)" }}
                    >
                      {primarySubtitle}
                    </div>
                  </div>
                </div>

                <div className="flex shrink-0 items-center gap-1.5">
                  {app.connected && app.canDisconnect ? (
                    <>
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => openDirectConnectModal(app)}
                        className="tp-press inline-flex h-[26px] items-center rounded-full px-2.5 transition-colors hover:bg-[var(--bg-raised)] cursor-pointer"
                        style={{
                          background: "var(--bg-subtle)",
                          border: "0.5px solid var(--edge-hairline)",
                          color: "var(--ink-secondary)",
                          fontSize: 11.5,
                          fontWeight: 500,
                        }}
                      >
                        更换
                      </button>
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void handleDisconnectDirectApp(app)}
                        className="tp-press inline-flex h-[26px] items-center rounded-full px-2.5 transition-colors hover:bg-[var(--bg-raised)] cursor-pointer"
                        style={{
                          background: "transparent",
                          border: "0.5px solid var(--edge-hairline)",
                          color: "var(--ink-tertiary)",
                          fontSize: 11.5,
                          fontWeight: 500,
                        }}
                      >
                        {isBusy ? "断开中…" : "断开"}
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => openDirectConnectModal(app)}
                      className="tp-press inline-flex h-[27px] items-center justify-center rounded-full px-3 font-medium transition-colors hover:bg-[var(--bg-raised)] cursor-pointer"
                      style={{
                        background: "var(--bg-subtle)",
                        border: "0.5px solid var(--edge-hairline)",
                        color: "var(--ink-primary)",
                        fontSize: 12,
                        fontWeight: 500,
                      }}
                    >
                      {app.connected ? "配置" : "连接"}
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </section>

      {/* Composio Managed Connections Header (兼容保留) */}
      <div
        className="flex flex-wrap items-baseline justify-between gap-2 pt-2 pb-1.5"
        style={{ borderBottom: "0.5px solid var(--edge-hairline)" }}
      >
        <div className="flex flex-wrap items-baseline gap-2">
          <h2
            className="m-0 font-medium"
            style={{ fontSize: 13.5, fontWeight: 600, color: "var(--ink-primary)" }}
          >
            Composio 托管连接（兼容保留）
          </h2>
          <span style={{ fontSize: 11.5, color: "var(--ink-tertiary)" }}>
            现有连接全部保留，可按需逐步迁移至上方原生直连
          </span>
        </div>
      </div>

      {/* Top Composio Key / Status Strip */}
      {showKeySetup ? (
        <section
          className="flex flex-wrap items-center justify-between gap-3 rounded-[14px] px-4 py-3 transition-all"
          style={{
            background: "var(--bg-card)",
            border: keyHighlight ? "0.5px solid var(--edge-strong)" : "0.5px solid var(--edge-hairline)",
          }}
        >
          <div className="flex min-w-[220px] flex-1 items-center gap-2.5">
            <div
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[9px]"
              style={{ background: "var(--bg-elevated)", color: "var(--ink-secondary)", border: "0.5px solid var(--edge-hairline)" }}
            >
              <KeyRound size={14} strokeWidth={1.7} />
            </div>
            <div className="min-w-0">
              <div className="font-medium" style={{ fontSize: 13, fontWeight: 500, color: "var(--ink-primary)" }}>
                连接 {totalCatalogCount}+ 常用应用与本机服务
              </div>
              <div
                className="truncate"
                style={{
                  fontSize: 11.5,
                  color: keyPromptHint ? "var(--ink-primary)" : "var(--ink-tertiary)",
                }}
              >
                {keyPromptHint ?? "密钥仅保存在本机，授权后所有 Bot 即刻获得实时工具访问"}
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <input
              ref={keyInputRef}
              type="password"
              value={apiKeyInput}
              onChange={(e) => setApiKeyInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") void handleSaveApiKey();
              }}
              placeholder="粘贴 Composio Key (ak_...)"
              className="font-mono-code h-[30px] w-[204px] rounded-full px-3 outline-none"
              style={{
                fontSize: 12,
                background: "var(--bg-elevated)",
                color: "var(--ink-primary)",
                border: "0.5px solid var(--edge-hairline)",
              }}
            />
            <Button
              size="sm"
              variant="primary"
              disabled={savingKey || !apiKeyInput.trim()}
              onClick={() => void handleSaveApiKey()}
            >
              {savingKey ? "同步中…" : "保存并同步"}
            </Button>
            {status.configured && editingKey ? (
              <>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={savingKey}
                  onClick={() => {
                    setEditingKey(false);
                    setKeyPromptHint(null);
                    setApiKeyInput("");
                  }}
                >
                  取消
                </Button>
                <Button size="sm" variant="ghost" disabled={savingKey} onClick={() => void handleClearApiKey()}>
                  清除
                </Button>
              </>
            ) : null}
            {!status.configured ? (
              <Button size="sm" variant="ghost" onClick={() => setCustomOpen(true)}>
                <Plus size={13} /> 自定义 MCP
              </Button>
            ) : null}
          </div>
        </section>
      ) : (
        <section className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <div
              className="inline-flex h-[28px] items-center gap-2 rounded-full px-3"
              style={{
                background: "var(--bg-card)",
                border: "0.5px solid var(--edge-hairline)",
                fontSize: 12,
                color: "var(--ink-secondary)",
              }}
            >
              <span
                style={{
                  width: 6,
                  height: 6,
                  borderRadius: "50%",
                  background: "var(--status-online)",
                  flexShrink: 0,
                }}
              />
              <span style={{ fontWeight: 550, color: "var(--ink-primary)" }}>密钥已同步</span>
              <span style={{ color: "var(--ink-muted)" }}>·</span>
              <span className="font-mono-code" style={{ color: "var(--ink-tertiary)" }}>
                {status.keyHint ?? "ak_••••"}
              </span>
              <span style={{ color: "var(--ink-muted)" }}>·</span>
              <span
                className="tp-tabular"
                style={{
                  fontWeight: connectedCount > 0 ? 560 : 450,
                  color: connectedCount > 0 ? "var(--status-online)" : "var(--ink-secondary)",
                }}
              >
                已连接 {connectedCount} 项
              </span>
            </div>

            <Button size="xs" variant="secondary" disabled={refreshing} onClick={() => void loadStatus(false)}>
              <RefreshCw size={12} className={refreshing ? "animate-spin" : ""} />
              同步已连接应用
            </Button>
          </div>

          <div className="flex items-center gap-1.5">
            <Button
              size="xs"
              variant="ghost"
              onClick={() => {
                setEditingKey(true);
                setKeyPromptHint(null);
              }}
            >
              更换密钥
            </Button>
            <Button size="xs" variant="secondary" onClick={() => setCustomOpen(true)}>
              <Plus size={12.5} /> 自定义 MCP
            </Button>
          </div>
        </section>
      )}

      {visibleError ? (
        <div
          className="flex items-center justify-between gap-3 rounded-[11px] px-3.5 py-2"
          style={{
            background: "var(--bg-subtle)",
            border: "0.5px solid var(--edge-hairline)",
            fontSize: 12,
            color: "var(--ink-secondary)",
          }}
        >
          <span className="min-w-0 flex-1 truncate">{visibleError}</span>
          <div className="flex shrink-0 items-center gap-1.5">
            <Button size="xs" variant="ghost" onClick={() => void loadStatus(false)}>
              重试
            </Button>
            {actionError ? (
              <Button size="xs" variant="ghost" onClick={() => setActionError(null)}>
                关闭
              </Button>
            ) : null}
          </div>
        </div>
      ) : null}

      {/* Calm Filter Chips + Search Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1">
          {filterTabs.map((tabName) => {
            const active = activeFilter === tabName;
            const label =
              tabName === "全部"
                ? `全部 (${visibleApps.length})`
                : tabName === "已连接" && connectedCount > 0
                  ? `已连接 (${connectedCount})`
                  : tabName;
            return (
              <button
                key={tabName}
                type="button"
                onClick={() => setActiveFilter(tabName)}
                className={`tp-chip${active ? " tp-is-active" : ""}`}
                style={{ fontWeight: active ? 550 : 420 }}
              >
                {label}
              </button>
            );
          })}
        </div>

        <div
          className="flex h-[32px] w-[240px] items-center gap-2 rounded-full px-3"
          style={{
            background: "var(--bg-card)",
            border: "0.5px solid var(--edge-hairline)",
          }}
        >
          <Search size={13} style={{ color: "var(--ink-muted)" }} className="shrink-0" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索应用…"
            className="min-w-0 flex-1 bg-transparent outline-none"
            style={{ fontSize: 12.5, color: "var(--ink-primary)" }}
          />
          {query ? (
            <button
              type="button"
              onClick={() => setQuery("")}
              aria-label="清空搜索"
              className="flex items-center justify-center rounded-full p-0.5"
              style={{ color: "var(--ink-muted)" }}
            >
              <X size={12} />
            </button>
          ) : null}
        </div>
      </div>

      {/* Category Sections with Calm 2-Column Rows (H3 AppsSection style) */}
      {groupedSections.length === 0 ? (
        <div className="flex w-full flex-col items-center justify-center gap-1.5 py-14 text-center">
          <div style={{ fontSize: 13.5, fontWeight: 550, color: "var(--ink-secondary)" }}>没有匹配的应用</div>
          <div style={{ fontSize: 12, color: "var(--ink-muted)" }}>试试切换分类筛选或清空搜索关键词</div>
        </div>
      ) : (
        <div className="flex flex-col gap-7">
          {groupedSections.map(({ category, items }) => (
            <section key={category} className="flex flex-col gap-2">
              <div
                className="flex items-center justify-between pb-1.5"
                style={{ borderBottom: "0.5px solid var(--edge-hairline)" }}
              >
                <h3 className="font-medium" style={{ fontSize: 12.5, fontWeight: 500, color: "var(--ink-secondary)", margin: 0 }}>
                  {category}
                </h3>
                <span className="tp-tabular" style={{ fontSize: 11.5, color: "var(--ink-muted)" }}>
                  {items.length}
                </span>
              </div>

              <div className="grid grid-cols-1 gap-x-8 gap-y-1.5 md:grid-cols-2">
                {items.map((app) => {
                  const slots = normalizeAppAccountSlots(app);
                  const isAuthorizing = !app.connected && (Boolean(authorizingUrls[app.slug]) || app.pending);
                  const isBusy = busySlug === app.slug;
                  const isAddingHere = addingAccountSlug === app.slug;

                  return (
                    <div
                      key={app.slug}
                      className="group flex flex-col gap-2 rounded-[11px] px-2.5 py-2.5 transition-colors hover:bg-[var(--bg-hover)]"
                    >
                      <div className="flex items-center justify-between gap-3">
                        <div className="flex min-w-0 flex-1 items-center gap-3">
                          <BrandLogo slug={app.slug} name={app.name} />
                          <div className="min-w-0 flex-1">
                            <div
                              className="truncate font-medium"
                              style={{ fontSize: 13.5, fontWeight: 500, color: "var(--ink-primary)" }}
                            >
                              {app.name}
                            </div>
                            <div
                              className="mt-0.5 truncate"
                              title={app.description}
                              style={{ fontSize: 12, color: "var(--ink-tertiary)" }}
                            >
                              {app.description}
                            </div>
                          </div>
                        </div>

                        <div className="flex shrink-0 items-center gap-1.5">
                          {app.connected || slots.length > 0 ? (
                            <>
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => {
                                  if (!status.configured) {
                                    focusKeySetupBanner(app.name);
                                    return;
                                  }
                                  setAddingAccountSlug(isAddingHere ? null : app.slug);
                                  setNewAccountLabel("");
                                }}
                                title={`为 ${app.name} 添加另一个账号（如工作/个人）`}
                                className="tp-press inline-flex h-[26px] items-center gap-1 rounded-full px-2.5 font-medium transition-colors hover:bg-[var(--bg-raised)] cursor-pointer"
                                style={{
                                  background: "var(--bg-subtle)",
                                  border: "0.5px solid var(--edge-hairline)",
                                  color: "var(--ink-secondary)",
                                  fontSize: 11,
                                  fontWeight: 500,
                                }}
                              >
                                <Plus size={11} />
                                <span>添加账号</span>
                              </button>
                              {slots.length === 0 ? (
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => void handleDisconnectApp(app)}
                                  title="点击断开连接"
                                  className="tp-press inline-flex h-[26px] items-center gap-1 rounded-full px-2.5 font-medium transition-colors cursor-pointer"
                                  style={{
                                    background: "color-mix(in srgb, var(--status-online) 10%, transparent)",
                                    color: "var(--status-online)",
                                    fontSize: 11.5,
                                    fontWeight: 500,
                                  }}
                                >
                                  <Check size={11} strokeWidth={2.4} />
                                  <span>{isBusy ? "断开中" : "已连接"}</span>
                                </button>
                              ) : null}
                            </>
                          ) : isAuthorizing ? (
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => void handleReopenAuth(app)}
                              title="重新打开浏览器授权页面"
                              className="tp-press inline-flex h-[27px] items-center gap-1.5 rounded-full px-3 font-medium cursor-pointer"
                              style={{
                                background: "var(--bg-subtle)",
                                color: "var(--ink-secondary)",
                                fontSize: 11.5,
                                fontWeight: 500,
                              }}
                            >
                              <Loader2 size={11} className="animate-spin" />
                              <span>授权中</span>
                              <ExternalLink size={10.5} />
                            </button>
                          ) : (
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => void handleConnectApp(app)}
                              className="tp-press inline-flex h-[27px] items-center justify-center rounded-full px-3 font-medium transition-colors hover:bg-[var(--bg-raised)] cursor-pointer"
                              style={{
                                background: "var(--bg-subtle)",
                                color: "var(--ink-primary)",
                                fontSize: 12,
                                fontWeight: 500,
                              }}
                            >
                              {isBusy ? "请求中…" : "连接"}
                            </button>
                          )}
                        </div>
                      </div>

                      {/* Multi-Account Slots Strip (工作 · 已连接 / 个人 · 已连接) */}
                      {slots.length > 0 ? (
                        <div className="flex flex-wrap items-center gap-1.5 pl-[44px]">
                          {slots.map((slot) => {
                            const isEditingThis = editingSlotId === slot.id;
                            const isSlotBusy = busySlotId === slot.id;
                            const isConnectedSlot = slot.status === "connected";

                            if (isEditingThis) {
                              return (
                                <div
                                  key={slot.id}
                                  className="inline-flex items-center gap-1 rounded-full px-2 py-0.5"
                                  style={{
                                    background: "var(--bg-elevated)",
                                    border: "0.5px solid var(--edge-strong)",
                                  }}
                                >
                                  <input
                                    autoFocus
                                    type="text"
                                    value={editingSlotLabel}
                                    disabled={isSlotBusy}
                                    onChange={(e) => setEditingSlotLabel(e.target.value)}
                                    onKeyDown={(e) => {
                                      if (e.key === "Enter") {
                                        e.preventDefault();
                                        void handleSaveSlotLabel(slot.id);
                                      } else if (e.key === "Escape") {
                                        setEditingSlotId(null);
                                      }
                                    }}
                                    placeholder="备注名称"
                                    className="w-[76px] border-0 bg-transparent text-[11px] text-[var(--ink-primary)] outline-none"
                                  />
                                  <button
                                    type="button"
                                    aria-label="保存备注"
                                    disabled={isSlotBusy}
                                    onClick={() => void handleSaveSlotLabel(slot.id)}
                                    className="flex h-4 w-4 items-center justify-center rounded-full border-0 bg-transparent p-0 text-[var(--ink-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                                  >
                                    <Check size={10.5} />
                                  </button>
                                  <button
                                    type="button"
                                    aria-label="取消编辑"
                                    disabled={isSlotBusy}
                                    onClick={() => setEditingSlotId(null)}
                                    className="flex h-4 w-4 items-center justify-center rounded-full border-0 bg-transparent p-0 text-[var(--ink-muted)] hover:bg-[var(--bg-hover)] cursor-pointer"
                                  >
                                    <X size={10.5} />
                                  </button>
                                </div>
                              );
                            }

                            return (
                              <div
                                key={slot.id}
                                className="inline-flex items-center gap-1 rounded-full px-2 py-0.5"
                                style={{
                                  background: isConnectedSlot
                                    ? "color-mix(in srgb, var(--status-online) 10%, transparent)"
                                    : "var(--bg-subtle)",
                                  border: "0.5px solid var(--edge-hairline)",
                                  fontSize: 11,
                                  color: isConnectedSlot ? "var(--status-online)" : "var(--ink-secondary)",
                                }}
                              >
                                <span
                                  className="h-1.5 w-1.5 shrink-0 rounded-full"
                                  style={{
                                    background: isConnectedSlot ? "var(--status-online)" : "var(--ink-muted)",
                                  }}
                                />
                                <span style={{ fontWeight: 500, color: "var(--ink-primary)" }}>
                                  {slot.label}
                                </span>
                                <span style={{ opacity: 0.7 }}>·</span>
                                <span>{isConnectedSlot ? "已连接" : "授权中"}</span>
                                <button
                                  type="button"
                                  aria-label={`重命名 ${slot.label}`}
                                  title="重命名账号标签"
                                  disabled={isSlotBusy}
                                  onClick={() => {
                                    setEditingSlotId(slot.id);
                                    setEditingSlotLabel(slot.label);
                                  }}
                                  className="ml-0.5 flex h-4 w-4 items-center justify-center rounded-full border-0 bg-transparent p-0 text-[var(--ink-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] cursor-pointer"
                                >
                                  <Pencil size={9.5} />
                                </button>
                                <button
                                  type="button"
                                  aria-label={`断开 ${slot.label}`}
                                  title="断开此账号"
                                  disabled={isSlotBusy}
                                  onClick={() => void handleDeleteAccountSlot(app, slot.id)}
                                  className="flex h-4 w-4 items-center justify-center rounded-full border-0 bg-transparent p-0 text-[var(--ink-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--status-danger)] cursor-pointer"
                                >
                                  {isSlotBusy ? <Loader2 size={9.5} className="animate-spin" /> : <X size={10} />}
                                </button>
                              </div>
                            );
                          })}
                        </div>
                      ) : null}

                      {/* Inline "+ 添加账号" Popover Bar */}
                      {isAddingHere ? (
                        <div
                          className="ml-[44px] flex flex-wrap items-center gap-1.5 rounded-[10px] px-2.5 py-2"
                          style={{
                            background: "var(--bg-elevated)",
                            border: "0.5px solid var(--edge-hairline)",
                          }}
                        >
                          <input
                            autoFocus
                            type="text"
                            value={newAccountLabel}
                            disabled={isBusy}
                            onChange={(e) => setNewAccountLabel(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === "Enter") {
                                e.preventDefault();
                                void handleConnectApp(app, {
                                  label: newAccountLabel,
                                  createNewAccount: true,
                                });
                              } else if (e.key === "Escape") {
                                setAddingAccountSlug(null);
                              }
                            }}
                            placeholder="账号标签（如：工作 / 个人）"
                            className="h-[26px] min-w-[128px] flex-1 rounded-[7px] px-2 text-[11.5px] text-[var(--ink-primary)] outline-none placeholder:text-[var(--ink-muted)]"
                            style={{
                              background: "var(--bg-canvas)",
                              border: "0.5px solid var(--edge-hairline)",
                            }}
                          />
                          <div className="flex items-center gap-1">
                            {QUICK_ACCOUNT_LABELS.map((preset) => (
                              <button
                                key={preset}
                                type="button"
                                disabled={isBusy}
                                onClick={() => setNewAccountLabel(preset)}
                                className="rounded-full border-0 px-2 py-0.5 text-[10.5px] text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                                style={{ background: "var(--bg-subtle)" }}
                              >
                                {preset}
                              </button>
                            ))}
                          </div>
                          <div className="ml-auto flex items-center gap-1">
                            <Button
                              size="xs"
                              variant="ghost"
                              disabled={isBusy}
                              onClick={() => {
                                setAddingAccountSlug(null);
                                setNewAccountLabel("");
                              }}
                            >
                              取消
                            </Button>
                            <Button
                              size="xs"
                              variant="primary"
                              disabled={isBusy}
                              onClick={() =>
                                void handleConnectApp(app, {
                                  label: newAccountLabel,
                                  createNewAccount: true,
                                })
                              }
                            >
                              {isBusy ? "请求中…" : "前往授权"}
                            </Button>
                          </div>
                        </div>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            </section>
          ))}
        </div>
      )}

      {/* Custom MCP Section */}
      {customServers.length > 0 ? (
        <section className="flex flex-col gap-2 pt-2">
          <div
            className="flex items-center justify-between pb-1.5"
            style={{ borderBottom: "0.5px solid var(--edge-hairline)" }}
          >
            <span className="font-medium" style={{ fontSize: 12.5, fontWeight: 500, color: "var(--ink-secondary)" }}>
              自定义 MCP 服务
            </span>
            <Button size="xs" variant="ghost" onClick={openCreateMcpModal}>
              <Plus size={12} /> 添加
            </Button>
          </div>
          <div className="grid grid-cols-1 gap-x-8 gap-y-1 md:grid-cols-2">
            {customServers.map((mcp) => (
              <div
                key={mcp.id}
                className="group flex items-center justify-between gap-3 rounded-[11px] px-2.5 py-2.5 hover:bg-[var(--bg-hover)]"
              >
                <div className="flex min-w-0 items-center gap-3">
                  <div
                    className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[10px]"
                    style={{ background: "var(--bg-card)", border: "0.5px solid var(--edge-hairline)" }}
                  >
                    <Plug size={15} style={{ color: "var(--ink-tertiary)" }} />
                  </div>
                  <div className="min-w-0">
                    <div className="truncate" style={{ fontSize: 13.5, fontWeight: 580 }}>
                      {mcp.name}
                    </div>
                    <div
                      className="font-mono-code truncate"
                      style={{ fontSize: 11.5, color: "var(--ink-muted)" }}
                    >
                      {mcp.commandOrUrl}
                    </div>
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  <button
                    type="button"
                    aria-label={`编辑 ${mcp.name}`}
                    title="编辑 MCP"
                    onClick={() => openEditMcpModal(mcp)}
                    className="tp-icon-btn tp-icon-btn-sm opacity-0 transition-opacity group-hover:opacity-100 focus:opacity-100"
                    style={{ color: "var(--ink-muted)" }}
                  >
                    <Pencil size={12.5} />
                  </button>
                  <button
                    type="button"
                    aria-label={`删除 ${mcp.name}`}
                    title="删除 MCP"
                    onClick={() => void handleDeleteCustomMcp(mcp)}
                    className="tp-icon-btn tp-icon-btn-sm opacity-0 transition-opacity group-hover:opacity-100 focus:opacity-100"
                    style={{ color: "var(--ink-muted)" }}
                  >
                    <Trash2 size={12.5} />
                  </button>
                  <Switch
                    checked={mcp.enabled}
                    onChange={async (next) => {
                      const ok = await desktopApi.patchMcpServer(mcp.id, { enabled: next });
                      if (!ok) {
                        setActionError(`切换 ${mcp.name} 状态失败`);
                        return;
                      }
                      await refreshSnapshot();
                    }}
                  />
                </div>
              </div>
            ))}
          </div>
        </section>
      ) : null}

      {/* External 3pace Public MCP Server Config */}
      <PublicMcpServerCard compact />

      <Modal
        open={customOpen}
        onClose={() => {
          setCustomOpen(false);
          setEditingMcpId(null);
          setCustomError(null);
        }}
        title={editingMcpId ? "编辑自定义 MCP 连接" : "添加自定义 MCP 连接"}
        subtitle="支持本机 stdio 进程命令或远程 Streamable HTTP MCP 地址。"
        footer={
          <>
            <Button
              variant="ghost"
              disabled={customBusy}
              onClick={() => {
                setCustomOpen(false);
                setEditingMcpId(null);
                setCustomError(null);
              }}
            >
              取消
            </Button>
            <Button
              variant="primary"
              disabled={customBusy || !customName.trim() || !customCmd.trim()}
              onClick={() => void handleSaveCustomMcp()}
            >
              {customBusy ? "保存中…" : editingMcpId ? "保存修改" : "添加"}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-3.5">
          <label className="flex flex-col gap-1.5">
            <span style={{ fontSize: 12.5, color: "var(--ink-secondary)" }}>连接名称</span>
            <input
              autoFocus
              value={customName}
              onChange={(e) => setCustomName(e.target.value)}
              placeholder="例如：内部数据库 / 本地文件系统 MCP"
              className="tp-input"
            />
          </label>
          <label className="flex flex-col gap-1.5">
            <span style={{ fontSize: 12.5, color: "var(--ink-secondary)" }}>启动命令或 HTTP URL</span>
            <input
              value={customCmd}
              onChange={(e) => setCustomCmd(e.target.value)}
              placeholder="npx -y @modelcontextprotocol/server-..."
              className="tp-input font-mono-code"
            />
          </label>
          {customError ? (
            <div style={{ fontSize: 12, color: "var(--status-danger)" }}>{customError}</div>
          ) : null}
        </div>
      </Modal>
      <Modal
        open={Boolean(directModalApp)}
        onClose={() => {
          if (directSubmitting) return;
          setDirectModalApp(null);
          setDirectModalError(null);
        }}
        title={directModalApp ? `连接 ${directModalApp.name}（原生直连）` : "原生直连"}
        subtitle="凭证将通过官方接口实时验证，验证通过后以 0600 权限仅保存在本机。"
        footer={
          <>
            <Button
              variant="ghost"
              disabled={directSubmitting}
              onClick={() => {
                setDirectModalApp(null);
                setDirectModalError(null);
              }}
            >
              取消
            </Button>
            <Button
              variant="primary"
              disabled={directSubmitting || !directTokenInput.trim()}
              onClick={() => void handleSubmitDirectConnect()}
            >
              {directSubmitting ? (
                <>
                  <Loader2 size={12.5} className="animate-spin" />
                  <span>正在实时验证…</span>
                </>
              ) : (
                "验证并连接"
              )}
            </Button>
          </>
        }
      >
        {directModalApp ? (
          <div className="flex flex-col gap-3.5">
            <label className="flex flex-col gap-1.5">
              <div className="flex items-center justify-between gap-2">
                <span style={{ fontSize: 12.5, color: "var(--ink-secondary)" }}>API Token / Key</span>
                {directModalApp.tokenHelpUrl ? (
                  <button
                    type="button"
                    onClick={() => openExternalUrl(directModalApp.tokenHelpUrl!)}
                    className="inline-flex items-center gap-1 border-0 bg-transparent p-0 cursor-pointer hover:underline"
                    style={{ fontSize: 11.5, color: "var(--ink-secondary)" }}
                  >
                    <span>前往获取 Token</span>
                    <ExternalLink size={11} />
                  </button>
                ) : null}
              </div>
              <input
                autoFocus
                type="password"
                value={directTokenInput}
                disabled={directSubmitting}
                onChange={(e) => setDirectTokenInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    void handleSubmitDirectConnect();
                  }
                }}
                placeholder={directModalApp.tokenPlaceholder ?? "粘贴 API Token"}
                className="tp-input font-mono-code"
              />
              {directModalApp.tokenHelpHint ? (
                <span style={{ fontSize: 11.5, color: "var(--ink-muted)" }}>
                  获取路径：{directModalApp.tokenHelpHint}
                </span>
              ) : null}
            </label>

            <label className="flex flex-col gap-1.5">
              <span style={{ fontSize: 12.5, color: "var(--ink-secondary)" }}>备注标签（可选）</span>
              <input
                type="text"
                value={directLabelInput}
                disabled={directSubmitting}
                onChange={(e) => setDirectLabelInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    void handleSubmitDirectConnect();
                  }
                }}
                placeholder="例如：工作账号 / 个人主号（留空将自动识别账号名）"
                className="tp-input"
              />
            </label>

            {directModalError ? (
              <div
                className="rounded-[9px] px-3 py-2"
                style={{
                  background: "color-mix(in srgb, var(--status-danger) 8%, transparent)",
                  border: "0.5px solid color-mix(in srgb, var(--status-danger) 28%, transparent)",
                  fontSize: 12,
                  color: "var(--status-danger)",
                }}
              >
                {directModalError}
              </div>
            ) : null}
          </div>
        ) : null}
      </Modal>
      <Modal
        open={mailModalOpen}
        onClose={() => {
          if (mailSubmitting) return;
          setMailModalOpen(false);
          setMailError(null);
          setMailAdvancedOpen(false);
        }}
        icon={renderMailProviderIcon(activeMailPreset)}
        title={activeMailPreset.id === "custom" ? "连接自定义邮箱" : `连接 ${activeMailPreset.cardTitle}`}
        subtitle="凭证仅保存在本机，无需任何云端中转"
        footer={
          <>
            <Button
              variant="ghost"
              disabled={mailSubmitting}
              onClick={() => {
                setMailModalOpen(false);
                setMailError(null);
                setMailAdvancedOpen(false);
              }}
            >
              取消
            </Button>
            <Button
              variant="primary"
              disabled={mailSubmitting || !mailEmail.trim() || !mailPassword.trim() || !mailImapHost.trim()}
              onClick={() => void handleSubmitMailAccount()}
            >
              {mailSubmitting ? (
                <>
                  <Loader2 size={12.5} className="animate-spin" />
                  <span>正在验证并同步…</span>
                </>
              ) : (
                "验证并绑定邮箱"
              )}
            </Button>
          </>
        }
      >
        {(() => {
          const activePreset = activeMailPreset;
          const isCustom = activePreset.id === "custom";
          const boundMailAccounts = mailAccountsByProvider[activePreset.id];
          const serverFields = (
            <div className="grid grid-cols-3 gap-2.5">
              <label className="col-span-2 flex flex-col gap-1">
                <span style={{ fontSize: 11.5, color: "var(--ink-tertiary)" }}>IMAP 服务器</span>
                <input
                  type="text"
                  value={mailImapHost}
                  disabled={mailSubmitting}
                  onChange={(e) => setMailImapHost(e.target.value)}
                  placeholder="imap.example.com"
                  className="tp-input font-mono-code"
                />
              </label>
              <label className="flex flex-col gap-1">
                <span style={{ fontSize: 11.5, color: "var(--ink-tertiary)" }}>
                  IMAP 端口 · {activePreset.imapTls}
                </span>
                <input
                  type="number"
                  value={mailImapPort}
                  disabled={mailSubmitting}
                  onChange={(e) => setMailImapPort(e.target.value)}
                  className="tp-input font-mono-code"
                />
              </label>
              <label className="col-span-2 flex flex-col gap-1">
                <span style={{ fontSize: 11.5, color: "var(--ink-tertiary)" }}>SMTP 服务器</span>
                <input
                  type="text"
                  value={mailSmtpHost}
                  disabled={mailSubmitting}
                  onChange={(e) => setMailSmtpHost(e.target.value)}
                  placeholder="smtp.example.com"
                  className="tp-input font-mono-code"
                />
              </label>
              <label className="flex flex-col gap-1">
                <span style={{ fontSize: 11.5, color: "var(--ink-tertiary)" }}>
                  SMTP 端口 · {activePreset.smtpTls}
                </span>
                <input
                  type="number"
                  value={mailSmtpPort}
                  disabled={mailSubmitting}
                  onChange={(e) => setMailSmtpPort(e.target.value)}
                  className="tp-input font-mono-code"
                />
              </label>
            </div>
          );

          return (
            <div className="flex flex-col gap-3.5">
              {boundMailAccounts.length > 0 ? (
                <div className="flex flex-col gap-1.5">
                  <span style={{ fontSize: 12.5, color: "var(--ink-secondary)" }}>
                    已连接 {activePreset.cardTitle} 账号
                  </span>
                  <div className="flex flex-wrap gap-1.5">
                    {boundMailAccounts.map((acc) => {
                      const deleting = Boolean(acc.id && mailDeletingId === acc.id);
                      return (
                        <span
                          key={acc.id || acc.email}
                          className="inline-flex items-center gap-1.5 rounded-full px-2.5 py-1"
                          style={{
                            background: "var(--bg-subtle)",
                            border: "0.5px solid var(--edge-hairline)",
                            fontSize: 11.5,
                            color: "var(--ink-primary)",
                          }}
                        >
                          <span
                            className="h-1.5 w-1.5 rounded-full"
                            style={{ background: "var(--status-online)" }}
                          />
                          <span className="max-w-[220px] truncate font-medium">{acc.email}</span>
                          {acc.id ? (
                            <button
                              type="button"
                              aria-label={`解绑 ${acc.email}`}
                              title="解绑此邮箱"
                              disabled={deleting}
                              onClick={() => void handleDeleteMailAccount(acc)}
                              className="flex h-3.5 w-3.5 items-center justify-center rounded-full border-0 bg-transparent p-0 text-[var(--ink-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--status-danger)] cursor-pointer"
                            >
                              {deleting ? <Loader2 size={9} className="animate-spin" /> : <X size={9.5} />}
                            </button>
                          ) : null}
                        </span>
                      );
                    })}
                  </div>
                </div>
              ) : null}

              <label className="flex flex-col gap-1.5">
                <span style={{ fontSize: 12.5, color: "var(--ink-secondary)" }}>邮箱地址</span>
                <input
                  autoFocus
                  type="email"
                  value={mailEmail}
                  disabled={mailSubmitting}
                  onChange={(e) => setMailEmail(e.target.value)}
                  placeholder={activePreset.placeholder}
                  className="tp-input"
                />
              </label>

              <div className="flex flex-col gap-1.5">
                <div className="flex items-center justify-between gap-2">
                  <label htmlFor="mail-connect-password" style={{ fontSize: 12.5, color: "var(--ink-secondary)" }}>
                    应用专用密码 / 授权码
                  </label>
                  {activePreset.helpUrl ? (
                    <a
                      href={activePreset.helpUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      onClick={(e) => {
                        e.preventDefault();
                        window.open(activePreset.helpUrl!, "_blank", "noopener,noreferrer");
                      }}
                      className="inline-flex items-center gap-0.5 transition-opacity hover:opacity-75"
                      style={{
                        fontSize: 12,
                        fontWeight: 500,
                        color: "var(--ink-secondary)",
                        textDecoration: "none",
                      }}
                    >
                      如何获取 ↗
                    </a>
                  ) : null}
                </div>
                <input
                  id="mail-connect-password"
                  type="password"
                  value={mailPassword}
                  disabled={mailSubmitting}
                  onChange={(e) => setMailPassword(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      void handleSubmitMailAccount();
                    }
                  }}
                  placeholder="粘贴应用专用密码或授权码"
                  className="tp-input font-mono-code"
                />
              </div>

              {isCustom ? (
                <>
                  {serverFields}
                  <label className="flex flex-col gap-1.5">
                    <span style={{ fontSize: 12, color: "var(--ink-tertiary)" }}>备注名称（可选）</span>
                    <input
                      type="text"
                      value={mailLabel}
                      disabled={mailSubmitting}
                      onChange={(e) => setMailLabel(e.target.value)}
                      placeholder="例如：工作邮箱 / 个人主号"
                      className="tp-input"
                    />
                  </label>
                </>
              ) : (
                <div className="flex flex-col gap-2.5 pt-0.5">
                  <button
                    type="button"
                    onClick={() => setMailAdvancedOpen((v) => !v)}
                    className="inline-flex w-fit items-center gap-1 border-0 bg-transparent p-0 transition-colors hover:text-[var(--ink-primary)] cursor-pointer"
                    style={{ fontSize: 12, color: "var(--ink-tertiary)" }}
                  >
                    <span>高级设置 {mailAdvancedOpen ? "▴" : "▾"}</span>
                  </button>
                  {mailAdvancedOpen ? (
                    <div
                      className="flex flex-col gap-3 rounded-[10px] p-3"
                      style={{
                        background: "var(--bg-subtle)",
                        border: "0.5px solid var(--edge-hairline)",
                      }}
                    >
                      <label className="flex flex-col gap-1">
                        <span style={{ fontSize: 11.5, color: "var(--ink-tertiary)" }}>备注名称（可选）</span>
                        <input
                          type="text"
                          value={mailLabel}
                          disabled={mailSubmitting}
                          onChange={(e) => setMailLabel(e.target.value)}
                          placeholder="例如：工作邮箱 / 个人主号"
                          className="tp-input"
                        />
                      </label>
                      {serverFields}
                    </div>
                  ) : null}
                </div>
              )}

              {mailError ? (
                <div
                  className="rounded-[9px] px-3 py-2"
                  style={{
                    background: "color-mix(in srgb, var(--status-danger) 8%, transparent)",
                    border: "0.5px solid color-mix(in srgb, var(--status-danger) 28%, transparent)",
                    fontSize: 12,
                    color: "var(--status-danger)",
                  }}
                >
                  {mailError}
                </div>
              ) : null}
            </div>
          );
        })()}
      </Modal>
    </div>
  );
}
