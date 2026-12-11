import type { ImPluginId, ImPluginStatus, SkillItem, ThinkingModulePreset } from "@3pace/shared";
import { Button, Modal, Switch } from "@3pace/ui";
import {
  ArrowUpRight,
  Check,
  ChevronDown,
  ChevronUp,
  Database,
  Download,
  Loader2,
  Pencil,
  Plug,
  Plus,
  RefreshCw,
  Search,
  Share2,
  ShieldAlert,
  ShieldCheck,
  Terminal,
  Trash2,
  User,
  Users,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { desktopApi } from "../lib/api.ts";
import { useAppState } from "../state/AppStateContext.tsx";
import { useI18n } from "../state/I18nContext.tsx";
import { BrandLogo } from "./studio/BrandLogo.tsx";
import { ConnectAppsPanel } from "./studio/ConnectAppsPanel.tsx";
import { SelectiveExportPanel } from "./studio/SelectiveExportPanel.tsx";
import { SkillEditorModal } from "./studio/SkillEditorModal.tsx";
import {
  BUILT_IN_THINKING_CATEGORIES,
  deriveThinkingCategories,
  formatPresetDescription,
  formatPresetShortLabel,
  formatSkillDescription,
  formatSkillDisplayName,
  isAllRoundDefaultPreset,
  normalizeThinkingCategory,
  resolvePresetSlotSkillId,
} from "./studio/thinkingConstants.ts";

type StudioTab = "apps" | "im_plugins" | "thinking" | "export";

const FALLBACK_IM_PLUGINS: ImPluginStatus[] = [
  {
    id: "feishu",
    name: "飞书 (Feishu)",
    subtitle: "官方国内版消息与群聊直连",
    transport: "cli",
    packageName: "@larksuite/cli",
    installed: true,
    enabled: false,
    connected: false,
    domain: "feishu",
    notes: "已内置官方国内版通道，点击登录连接即可同步会话与文档",
  },
  {
    id: "lark",
    name: "Lark (海外版)",
    subtitle: "官方海外版消息与群聊直连",
    transport: "cli",
    packageName: "@larksuite/cli",
    installed: true,
    enabled: false,
    connected: false,
    domain: "lark",
    notes: "已内置官方海外版通道，可与国内飞书账号并存使用",
  },
  {
    id: "imessage",
    name: "iMessage / 短信",
    subtitle: "Mac 原生消息只读（免配置）",
    transport: "local_db",
    packageName: "macos-messages-db",
    installed: true,
    enabled: false,
    connected: false,
    domain: null,
    notes: "直接读取本机原生消息数据库，无需额外账号授权",
  },
  {
    id: "whatsapp",
    name: "WhatsApp",
    subtitle: "多端扫码桥接",
    transport: "mcp",
    packageName: "whatsapp-mcp",
    installed: false,
    enabled: false,
    connected: false,
    domain: null,
    notes: "多端扫码配对，本机同步消息与媒体",
  },
  {
    id: "telegram",
    name: "Telegram",
    subtitle: "个人号私聊与群聊检索",
    transport: "mcp",
    packageName: "telegram-mcp",
    installed: false,
    enabled: false,
    connected: false,
    domain: null,
    notes: "支持全部私聊与群聊历史消息检索",
  },
  {
    id: "slack",
    name: "Slack",
    subtitle: "工作区频道与讨论串",
    transport: "mcp",
    packageName: "@modelcontextprotocol/server-slack",
    installed: false,
    enabled: false,
    connected: false,
    domain: null,
    notes: "连接 Slack 工作区频道、讨论串与历史消息",
  },
  {
    id: "discord",
    name: "Discord",
    subtitle: "社区服务器与频道消息",
    transport: "mcp",
    packageName: "discord-mcp",
    installed: false,
    enabled: false,
    connected: false,
    domain: null,
    notes: "连接 Discord 服务器频道与私信记录",
  },
];

function getTransportBadgeMeta(transport: ImPluginStatus["transport"]): {
  label: string;
  Icon: typeof Terminal;
} {
  if (transport === "cli") return { label: "官方 CLI", Icon: Terminal };
  if (transport === "local_db") return { label: "本机只读库", Icon: Database };
  return { label: "MCP 插件", Icon: Plug };
}

function openExternalUrlSafe(url: string) {
  if (window.threePace?.openExternal) {
    void window.threePace.openExternal(url);
  } else {
    window.open(url, "_blank", "noopener,noreferrer");
  }
}

function getImLoginModalMeta(plugin: ImPluginStatus | null): {
  title: string;
  subtitle: string;
  submitLabel: string;
} {
  if (!plugin) return { title: "登录连接", subtitle: "", submitLabel: "连接" };
  if (plugin.id === "feishu" || plugin.id === "lark") {
    return {
      title: `连接 ${plugin.name}`,
      subtitle: "填写开放平台应用的 App ID 与 App Secret，保存后将打开浏览器完成 OAuth 授权。",
      submitLabel: "开始 OAuth 授权",
    };
  }
  if (plugin.id === "slack") {
    return {
      title: "连接 Slack",
      subtitle: "粘贴工作区 OAuth Token，服务端将调用 Slack auth.test 验证并连接。",
      submitLabel: "验证并连接",
    };
  }
  if (plugin.id === "discord") {
    return {
      title: "连接 Discord",
      subtitle: "填写 Discord Bot Token，服务端将调用 /users/@me 验证并连接。",
      submitLabel: "验证并连接",
    };
  }
  if (plugin.id === "telegram") {
    return {
      title: "连接 Telegram Bot",
      subtitle: "填入 @BotFather 颁发的 Bot Token，服务端将实时调用 getMe 验证有效性。",
      submitLabel: "验证并连接",
    };
  }
  if (plugin.id === "whatsapp") {
    return {
      title: "WhatsApp 接入说明",
      subtitle: "WhatsApp 需通过本机 WhatsApp Desktop 或开源扫码桥接服务配对，当前不伪造连接状态。",
      submitLabel: "关闭",
    };
  }
  return {
    title: `连接 ${plugin.name}`,
    subtitle: plugin.subtitle || "",
    submitLabel: "开始连接",
  };
}

function ImPluginsPanel({
  initialPlugins,
  onMutated,
}: {
  initialPlugins?: ImPluginStatus[];
  onMutated: () => Promise<void>;
}) {
  const { locale, t } = useI18n();
  const isZh = locale === "zh-CN";

  const [plugins, setPlugins] = useState<ImPluginStatus[]>(() => {
    const base = initialPlugins && initialPlugins.length > 0 ? initialPlugins : FALLBACK_IM_PLUGINS;
    return base.filter((p) => p.id !== "wechat");
  });
  const [refreshing, setRefreshing] = useState(false);
  const [installingId, setInstallingId] = useState<ImPluginId | null>(null);
  const [loggingInId, setLoggingInId] = useState<ImPluginId | null>(null);
  const [togglingId, setTogglingId] = useState<ImPluginId | null>(null);
  const [disconnectingId, setDisconnectingId] = useState<ImPluginId | null>(null);
  const [feedbackById, setFeedbackById] = useState<Record<string, { tone: "ok" | "err"; text: string }>>({});
  const [oauthPolling, setOauthPolling] = useState<{ pluginId: ImPluginId; startedAt: number } | null>(null);

  // Platform-specific clean white login modal state
  const [loginModalPluginId, setLoginModalPluginId] = useState<ImPluginId | null>(null);
  const [expandedGuideIds, setExpandedGuideIds] = useState<Record<string, boolean>>({});
  const [appIdDraft, setAppIdDraft] = useState("");
  const [appSecretDraft, setAppSecretDraft] = useState("");
  const [tokenDraft, setTokenDraft] = useState("");
  const [modalError, setModalError] = useState<string | null>(null);

  const loadPlugins = useCallback(async (silent = false) => {
    if (!silent) setRefreshing(true);
    try {
      const list = await desktopApi.fetchImPlugins();
      if (list.length > 0) {
        setPlugins(list.filter((p) => p.id !== "wechat"));
      }
    } finally {
      if (!silent) setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void loadPlugins(false);
  }, [loadPlugins]);

  // Auto-poll Feishu/Lark OAuth login every 2.5s for up to 120s until connected === true
  useEffect(() => {
    if (!oauthPolling) return;
    let cancelled = false;
    const timer = window.setInterval(async () => {
      if (cancelled) return;
      if (Date.now() - oauthPolling.startedAt > 120_000) {
        setOauthPolling(null);
        return;
      }
      const list = await desktopApi.fetchImPlugins();
      if (cancelled || list.length === 0) return;
      const filtered = list.filter((p) => p.id !== "wechat");
      setPlugins(filtered);
      const target = filtered.find((p) => p.id === oauthPolling.pluginId);
      if (target?.connected) {
        setOauthPolling(null);
        setFeedbackById((prev) => ({
          ...prev,
          [target.id]: { tone: "ok", text: "授权登录已完成，账号已连接" },
        }));
        await onMutated();
      }
    }, 2500);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [oauthPolling, onMutated]);

  const openLoginModal = (plugin: ImPluginStatus) => {
    setLoginModalPluginId(plugin.id);
    setAppIdDraft("");
    setAppSecretDraft("");
    setTokenDraft("");
    setModalError(null);
  };

  const closeLoginModal = () => {
    if (loggingInId) return;
    setLoginModalPluginId(null);
    setModalError(null);
  };

  const handleInstall = async (plugin: ImPluginStatus) => {
    if (installingId) return;
    setInstallingId(plugin.id);
    setFeedbackById((prev) => {
      const next = { ...prev };
      delete next[plugin.id];
      return next;
    });
    try {
      const res = await desktopApi.installImPlugin(plugin.id);
      if (res.plugin) {
        setPlugins((prev) => prev.map((p) => (p.id === plugin.id ? res.plugin! : p)));
      }
      if (res.ok) {
        setFeedbackById((prev) => ({
          ...prev,
          [plugin.id]: {
            tone: "ok",
            text: "运行环境已就绪，点击「登录连接」即可绑定账号",
          },
        }));
      } else {
        setFeedbackById((prev) => ({
          ...prev,
          [plugin.id]: {
            tone: "err",
            text: res.error || "后台初始化未完成，请检查网络后点击重试",
          },
        }));
      }
      await loadPlugins(true);
      await onMutated();
    } finally {
      setInstallingId(null);
    }
  };

  const handleLoginPlugin = async (
    plugin: ImPluginStatus,
    payload?: {
      appId?: string;
      appSecret?: string;
      token?: string;
      apiId?: string;
      apiHash?: string;
      phone?: string;
    },
    fromModal = false,
  ) => {
    if (loggingInId) return;
    setLoggingInId(plugin.id);
    setModalError(null);
    setFeedbackById((prev) => {
      const next = { ...prev };
      delete next[plugin.id];
      return next;
    });
    try {
      const res = await desktopApi.loginImPlugin(plugin.id, payload);
      if (res.plugin) {
        setPlugins((prev) => prev.map((p) => (p.id === plugin.id ? res.plugin! : p)));
      }
      if (res.loginUrl) {
        openExternalUrlSafe(res.loginUrl);
      }
      if (res.ok) {
        setFeedbackById((prev) => ({
          ...prev,
          [plugin.id]: {
            tone: "ok",
            text:
              res.message ||
              (res.loginUrl ? "已打开授权登录页，完成登录后将自动同步" : "账号已连接"),
          },
        }));
        if ((plugin.id === "feishu" || plugin.id === "lark") && !res.plugin?.connected) {
          setOauthPolling({ pluginId: plugin.id, startedAt: Date.now() });
        }
        if (fromModal) {
          setLoginModalPluginId(null);
        }
      } else {
        const rawErr = res.error?.trim();
        const errText =
          res.message?.trim() ||
          (rawErr && rawErr !== "whatsapp_qr_bridge_required"
            ? rawErr
            : plugin.setupGuide?.steps?.[0] || "连接未完成，请检查配置后重试");
        if (fromModal) {
          setModalError(errText);
        } else {
          setFeedbackById((prev) => ({
            ...prev,
            [plugin.id]: {
              tone: "err",
              text: errText,
            },
          }));
        }
      }
      await loadPlugins(true);
      await onMutated();
    } finally {
      setLoggingInId(null);
    }
  };

  const handleToggle = async (plugin: ImPluginStatus, enabled: boolean) => {
    if (togglingId === plugin.id) return;
    const prevEnabled = plugin.enabled;
    setTogglingId(plugin.id);
    setPlugins((prev) => prev.map((p) => (p.id === plugin.id ? { ...p, enabled } : p)));
    try {
      const res = await desktopApi.toggleImPlugin(plugin.id, enabled);
      if (!res.ok) {
        setPlugins((prev) => prev.map((p) => (p.id === plugin.id ? { ...p, enabled: prevEnabled } : p)));
        setFeedbackById((prev) => ({
          ...prev,
          [plugin.id]: { tone: "err", text: "切换启用状态失败，请稍后重试" },
        }));
        return;
      }
      if (res.plugin) {
        setPlugins((prev) => prev.map((p) => (p.id === plugin.id ? res.plugin! : p)));
      }
      await onMutated();
    } finally {
      setTogglingId(null);
    }
  };

  const handleDisconnect = async (plugin: ImPluginStatus) => {
    if (disconnectingId) return;
    setDisconnectingId(plugin.id);
    try {
      const res = await desktopApi.updateImPluginAuth(plugin.id, {
        accountLabel: null,
        connected: false,
      });
      if (res.plugin) {
        setPlugins((prev) => prev.map((p) => (p.id === plugin.id ? res.plugin! : p)));
      }
      setFeedbackById((prev) => {
        const next = { ...prev };
        delete next[plugin.id];
        return next;
      });
      await onMutated();
    } finally {
      setDisconnectingId(null);
    }
  };

  const enabledCount = useMemo(() => plugins.filter((p) => p.enabled).length, [plugins]);
  const installedCount = useMemo(() => plugins.filter((p) => p.installed).length, [plugins]);

  const loginModalPlugin = loginModalPluginId
    ? plugins.find((p) => p.id === loginModalPluginId) ?? null
    : null;
  const loginModalMeta = getImLoginModalMeta(loginModalPlugin);

  const canSubmitLoginModal = useMemo(() => {
    if (!loginModalPlugin) return false;
    if (loginModalPlugin.id === "feishu" || loginModalPlugin.id === "lark") {
      return Boolean(appIdDraft.trim() && appSecretDraft.trim());
    }
    if (
      loginModalPlugin.id === "slack" ||
      loginModalPlugin.id === "discord" ||
      loginModalPlugin.id === "telegram"
    ) {
      return Boolean(tokenDraft.trim());
    }
    return true;
  }, [loginModalPlugin, appIdDraft, appSecretDraft, tokenDraft]);

  const handleSubmitLoginModal = () => {
    if (!loginModalPlugin || !canSubmitLoginModal || loggingInId) return;
    if (loginModalPlugin.id === "whatsapp") {
      closeLoginModal();
      return;
    }
    if (loginModalPlugin.id === "feishu" || loginModalPlugin.id === "lark") {
      void handleLoginPlugin(
        loginModalPlugin,
        { appId: appIdDraft.trim(), appSecret: appSecretDraft.trim() },
        true,
      );
      return;
    }
    if (
      loginModalPlugin.id === "slack" ||
      loginModalPlugin.id === "discord" ||
      loginModalPlugin.id === "telegram"
    ) {
      void handleLoginPlugin(loginModalPlugin, { token: tokenDraft.trim() }, true);
      return;
    }
    void handleLoginPlugin(loginModalPlugin, undefined, true);
  };

  return (
    <div className="mx-auto flex w-full max-w-[960px] flex-col gap-5 pt-2">
      {/* Top Status & Principle Strip */}
      <section
        className="flex flex-wrap items-center justify-between gap-3 rounded-[14px] px-4 py-3"
        style={{
          background: "var(--bg-elevated)",
          border: "0.5px solid var(--edge-hairline)",
        }}
      >
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <div className="flex flex-wrap items-center gap-2">
            <span style={{ fontSize: 13, fontWeight: 500, color: "var(--ink-primary)" }}>
              消息渠道连接
            </span>
            <span
              className="tp-tabular rounded-full px-2 py-0.5"
              style={{
                fontSize: 11,
                fontWeight: 400,
                background: "var(--bg-subtle)",
                color: "var(--ink-secondary)",
              }}
            >
              已就绪 {installedCount} / {plugins.length} · 已启用 {enabledCount}
            </span>
          </div>
          <p className="m-0" style={{ fontSize: 12, fontWeight: 400, color: "var(--ink-tertiary)" }}>
            常用消息渠道已在后台预置运行环境，就绪后直接点击「登录连接」即可绑定账号并同步消息。
          </p>
        </div>

        <Button size="xs" variant="secondary" disabled={refreshing} onClick={() => void loadPlugins(false)}>
          <RefreshCw size={12} className={refreshing ? "animate-spin" : ""} />
          <span>{refreshing ? "刷新中…" : "刷新状态"}</span>
        </Button>
      </section>

      {/* 7 Real IM Plugin Cards */}
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
        {plugins.map((plugin) => {
          const { label: transportLabel, Icon: TransportIcon } = getTransportBadgeMeta(plugin.transport);
          const isInstalling = installingId === plugin.id || Boolean(plugin.installing);
          const isLoggingIn = loggingInId === plugin.id;
          const isToggling = togglingId === plugin.id;
          const isDisconnecting = disconnectingId === plugin.id;
          const cardFeedback = feedbackById[plugin.id];
          const isZeroInstall = plugin.id === "imessage" || plugin.id === "telegram";
          const isOneClickConnect = plugin.id === "imessage";
          const isGuideExpanded = Boolean(expandedGuideIds[plugin.id]);
          const setupGuide = plugin.setupGuide;

          return (
            <div
              key={plugin.id}
              className="flex flex-col justify-between gap-3 rounded-[14px] p-4 transition-colors"
              style={{
                background: "var(--bg-elevated)",
                border: plugin.enabled
                  ? "0.5px solid var(--edge-strong)"
                  : "0.5px solid var(--edge-hairline)",
              }}
            >
              <div className="flex flex-col gap-2.5">
                {/* Header: Icon + Name + Toggle */}
                <div className="flex items-start justify-between gap-3">
                  <div className="flex min-w-0 items-center gap-2.5">
                    <BrandLogo slug={plugin.id} name={plugin.name} size={36} iconSize={20} />
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span
                          className="truncate"
                          style={{ fontSize: 13.5, fontWeight: 500, color: "var(--ink-primary)" }}
                        >
                          {plugin.name}
                        </span>
                      </div>
                      <div
                        className="mt-0.5 truncate"
                        title={plugin.subtitle}
                        style={{ fontSize: 11.5, fontWeight: 400, color: "var(--ink-tertiary)" }}
                      >
                        {plugin.subtitle}
                      </div>
                    </div>
                  </div>

                  <Switch
                    checked={plugin.enabled}
                    disabled={isToggling || (!plugin.installed && !isZeroInstall)}
                    onChange={(next) => void handleToggle(plugin, next)}
                  />
                </div>

                {/* Badges Row: Transport + Region + Install Status (flattened hairlines, zero nested gray pills) */}
                <div className="flex flex-wrap items-center gap-1.5">
                  <span
                    className="inline-flex items-center gap-1 rounded-full px-2 py-0.5"
                    style={{
                      fontSize: 10.5,
                      fontWeight: 500,
                      border: "0.5px solid var(--edge-hairline)",
                      color: "var(--ink-secondary)",
                    }}
                  >
                    <TransportIcon size={10.5} />
                    <span>{transportLabel}</span>
                  </span>

                  {plugin.domain ? (
                    <span
                      className="rounded-full px-2 py-0.5"
                      style={{
                        fontSize: 10.5,
                        fontWeight: 400,
                        border: "0.5px solid var(--edge-hairline)",
                        color: "var(--ink-tertiary)",
                      }}
                    >
                      {plugin.domain === "feishu" ? "国内版" : "海外版"}
                    </span>
                  ) : null}

                  <span
                    className="inline-flex items-center gap-1 rounded-full px-2 py-0.5"
                    style={{
                      fontSize: 10.5,
                      fontWeight: 500,
                      background:
                        plugin.installed || isZeroInstall
                          ? "color-mix(in srgb, var(--status-online) 10%, transparent)"
                          : "transparent",
                      border:
                        plugin.installed || isZeroInstall
                          ? "none"
                          : "0.5px solid var(--edge-hairline)",
                      color:
                        plugin.installed || isZeroInstall
                          ? "var(--status-online)"
                          : "var(--ink-tertiary)",
                    }}
                  >
                    {isInstalling ? (
                      <Loader2 size={10} className="animate-spin" />
                    ) : (
                      <span
                        className="h-1.5 w-1.5 rounded-full"
                        style={{
                          background:
                            plugin.installed || isZeroInstall
                              ? "var(--status-online)"
                              : "var(--edge-strong)",
                        }}
                      />
                    )}
                    <span>
                      {plugin.installed || isZeroInstall
                        ? isZh
                          ? "已就绪"
                          : t("studio.installed", "Ready")
                        : isInstalling
                          ? "正在就绪…"
                          : "后台初始化"}
                    </span>
                  </span>
                </div>

                {/* Clean Consumer Notes */}
                {plugin.notes ? (
                  <p
                    className="m-0 line-clamp-2"
                    style={{ fontSize: 12, fontWeight: 400, lineHeight: 1.45, color: "var(--ink-tertiary)" }}
                  >
                    {plugin.notes}
                  </p>
                ) : null}

                {/* Structured Setup Guide (portal link + numbered steps for all 7 IM plugins) */}
                {setupGuide && (setupGuide.portalUrl || setupGuide.steps.length > 0) ? (
                  <div className="flex flex-col gap-1.5">
                    <div className="flex flex-wrap items-center gap-2.5">
                      <button
                        type="button"
                        onClick={() =>
                          setExpandedGuideIds((prev) => ({ ...prev, [plugin.id]: !prev[plugin.id] }))
                        }
                        className="inline-flex items-center gap-1 border-0 bg-transparent p-0 text-[11.5px] font-medium cursor-pointer hover:underline"
                        style={{ color: "var(--ink-secondary)" }}
                      >
                        <span>{isGuideExpanded ? "收起配置指引" : "查看配置指引"}</span>
                      </button>
                      {setupGuide.portalUrl ? (
                        <a
                          href={setupGuide.portalUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          onClick={(e) => {
                            e.preventDefault();
                            openExternalUrlSafe(setupGuide.portalUrl!);
                          }}
                          className="inline-flex items-center gap-0.5 text-[11.5px] font-medium hover:underline"
                          style={{ color: "var(--ink-primary)" }}
                        >
                          <span>{setupGuide.portalLabel || "打开官方配置页"}</span>
                          <ArrowUpRight size={11} />
                        </a>
                      ) : null}
                    </div>
                    {isGuideExpanded && setupGuide.steps.length > 0 ? (
                      <ol
                        className="m-0 flex flex-col gap-1 pl-4"
                        style={{
                          fontSize: 11.5,
                          lineHeight: 1.5,
                          color: "var(--ink-tertiary)",
                        }}
                      >
                        {setupGuide.steps.map((step, i) => (
                          <li key={i}>{step}</li>
                        ))}
                      </ol>
                    ) : null}
                  </div>
                ) : null}

                {cardFeedback ? (
                  <div
                    className="rounded-[8px] px-2.5 py-1.5"
                    style={{
                      fontSize: 11.5,
                      fontWeight: 400,
                      border: "0.5px solid var(--edge-hairline)",
                      color: cardFeedback.tone === "err" ? "var(--status-danger)" : "var(--ink-secondary)",
                    }}
                  >
                    {cardFeedback.text}
                  </div>
                ) : null}
              </div>

              {/* Footer: Clean Platform-Specific Connect Flow */}
              <div
                className="flex flex-col gap-2 pt-2.5"
                style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-1.5">
                    <span
                      className="h-1.5 w-1.5 shrink-0 rounded-full"
                      style={{
                        background: plugin.connected ? "var(--status-online)" : "var(--ink-muted)",
                      }}
                    />
                    <span
                      className="truncate"
                      style={{
                        fontSize: 11.5,
                        fontWeight: plugin.connected ? 500 : 400,
                        color: plugin.connected ? "var(--status-online)" : "var(--ink-tertiary)",
                      }}
                    >
                      {plugin.connected
                        ? plugin.accountLabel
                          ? `已连接 · ${plugin.accountLabel}`
                          : "已连接"
                        : plugin.installed || isZeroInstall
                          ? "已就绪，可直接登录连接"
                          : isInstalling
                            ? "正在就绪…"
                            : "后台运行环境初始化中"}
                    </span>
                  </div>

                  <div className="flex shrink-0 items-center gap-1.5">
                    {plugin.id === "whatsapp" ? (
                      <Button
                        size="xs"
                        variant="secondary"
                        onClick={() => openLoginModal(plugin)}
                      >
                        <span>查看配对说明</span>
                      </Button>
                    ) : !plugin.installed && !isZeroInstall ? (
                      <Button
                        size="xs"
                        variant="secondary"
                        disabled={isInstalling}
                        onClick={() => void handleInstall(plugin)}
                      >
                        {isInstalling ? (
                          <Loader2 size={11.5} className="animate-spin" />
                        ) : (
                          <RefreshCw size={11} />
                        )}
                        <span>{isInstalling ? "正在就绪…" : "重试"}</span>
                      </Button>
                    ) : !plugin.connected ? (
                      <Button
                        size="xs"
                        variant="primary"
                        disabled={isLoggingIn}
                        onClick={() => {
                          if (isOneClickConnect) {
                            void handleLoginPlugin(plugin);
                          } else {
                            openLoginModal(plugin);
                          }
                        }}
                      >
                        {isLoggingIn ? <Loader2 size={11.5} className="animate-spin" /> : null}
                        <span>
                          {isLoggingIn
                            ? "连接中…"
                            : plugin.id === "imessage"
                              ? "连接本机 iMessage"
                              : "登录连接"}
                        </span>
                      </Button>
                    ) : (
                      <Button
                        size="xs"
                        variant="secondary"
                        disabled={isDisconnecting}
                        onClick={() => void handleDisconnect(plugin)}
                      >
                        <span>{isDisconnecting ? "断开中…" : "断开连接"}</span>
                      </Button>
                    )}
                  </div>
                </div>
              </div>
            </div>
          );
        })}
      </div>

      {/* Platform-Specific Clean White Login Modal */}
      <Modal
        open={Boolean(loginModalPlugin)}
        onClose={closeLoginModal}
        title={loginModalMeta.title}
        subtitle={loginModalMeta.subtitle}
        footer={
          <>
            <Button variant="ghost" disabled={Boolean(loggingInId)} onClick={closeLoginModal}>
              取消
            </Button>
            <Button
              variant="primary"
              disabled={!canSubmitLoginModal || Boolean(loggingInId)}
              onClick={handleSubmitLoginModal}
            >
              {loggingInId ? <Loader2 size={12.5} className="animate-spin" /> : null}
              <span>{loggingInId ? "连接中…" : loginModalMeta.submitLabel}</span>
            </Button>
          </>
        }
      >
        {loginModalPlugin ? (
          <div className="flex flex-col gap-3.5">
            {/* Inline Structured Setup Guide inside Modal */}
            {loginModalPlugin.setupGuide &&
            (loginModalPlugin.setupGuide.portalUrl || loginModalPlugin.setupGuide.steps.length > 0) ? (
              <div
                className="flex flex-col gap-1.5 rounded-[10px] px-3 py-2.5"
                style={{ border: "0.5px solid var(--edge-hairline)" }}
              >
                <div className="flex items-center justify-between gap-2">
                  <span style={{ fontSize: 11.5, fontWeight: 500, color: "var(--ink-secondary)" }}>
                    配置步骤
                  </span>
                  {loginModalPlugin.setupGuide.portalUrl ? (
                    <a
                      href={loginModalPlugin.setupGuide.portalUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      onClick={(e) => {
                        e.preventDefault();
                        openExternalUrlSafe(loginModalPlugin.setupGuide!.portalUrl!);
                      }}
                      className="inline-flex items-center gap-0.5 text-[11.5px] font-medium hover:underline"
                      style={{ color: "var(--ink-primary)" }}
                    >
                      <span>{loginModalPlugin.setupGuide.portalLabel || "打开官方后台"}</span>
                      <ArrowUpRight size={11} />
                    </a>
                  ) : null}
                </div>
                {loginModalPlugin.setupGuide.steps.length > 0 ? (
                  <ol
                    className="m-0 flex flex-col gap-1 pl-4"
                    style={{ fontSize: 11.5, lineHeight: 1.5, color: "var(--ink-tertiary)" }}
                  >
                    {loginModalPlugin.setupGuide.steps.map((step, idx) => (
                      <li key={idx}>{step}</li>
                    ))}
                  </ol>
                ) : null}
              </div>
            ) : null}

            {loginModalPlugin.id === "feishu" || loginModalPlugin.id === "lark" ? (
              <>
                <label className="flex flex-col gap-1.5">
                  <span style={{ fontSize: 12, fontWeight: 500, color: "var(--ink-secondary)" }}>
                    App ID
                  </span>
                  <input
                    autoFocus
                    type="text"
                    value={appIdDraft}
                    disabled={Boolean(loggingInId)}
                    onChange={(e) => setAppIdDraft(e.target.value)}
                    placeholder="cli_a1b2c3d4e5f6g7h8"
                    className="tp-input font-mono-code w-full"
                    style={{ fontSize: 12.5 }}
                  />
                </label>
                <label className="flex flex-col gap-1.5">
                  <span style={{ fontSize: 12, fontWeight: 500, color: "var(--ink-secondary)" }}>
                    App Secret
                  </span>
                  <input
                    type="password"
                    value={appSecretDraft}
                    disabled={Boolean(loggingInId)}
                    onChange={(e) => setAppSecretDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && canSubmitLoginModal) {
                        e.preventDefault();
                        handleSubmitLoginModal();
                      }
                    }}
                    placeholder="输入应用 App Secret"
                    className="tp-input font-mono-code w-full"
                    style={{ fontSize: 12.5 }}
                  />
                </label>
              </>
            ) : loginModalPlugin.id === "slack" ? (
              <label className="flex flex-col gap-1.5">
                <span style={{ fontSize: 12, fontWeight: 500, color: "var(--ink-secondary)" }}>
                  OAuth Token (xoxp- / xoxb-)
                </span>
                <input
                  autoFocus
                  type="password"
                  value={tokenDraft}
                  disabled={Boolean(loggingInId)}
                  onChange={(e) => setTokenDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && canSubmitLoginModal) {
                      e.preventDefault();
                      handleSubmitLoginModal();
                    }
                  }}
                  placeholder="xoxb-... 或 xoxp-..."
                  className="tp-input font-mono-code w-full"
                  style={{ fontSize: 12.5 }}
                />
              </label>
            ) : loginModalPlugin.id === "discord" ? (
              <label className="flex flex-col gap-1.5">
                <span style={{ fontSize: 12, fontWeight: 500, color: "var(--ink-secondary)" }}>
                  Bot Token
                </span>
                <input
                  autoFocus
                  type="password"
                  value={tokenDraft}
                  disabled={Boolean(loggingInId)}
                  onChange={(e) => setTokenDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && canSubmitLoginModal) {
                      e.preventDefault();
                      handleSubmitLoginModal();
                    }
                  }}
                  placeholder="粘贴 Discord Bot Token"
                  className="tp-input font-mono-code w-full"
                  style={{ fontSize: 12.5 }}
                />
              </label>
            ) : loginModalPlugin.id === "telegram" ? (
              <div className="flex flex-col gap-2">
                <label className="flex flex-col gap-1.5">
                  <span style={{ fontSize: 12, fontWeight: 500, color: "var(--ink-secondary)" }}>
                    @BotFather Bot Token
                  </span>
                  <input
                    autoFocus
                    type="password"
                    value={tokenDraft}
                    disabled={Boolean(loggingInId)}
                    onChange={(e) => setTokenDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && canSubmitLoginModal) {
                        e.preventDefault();
                        handleSubmitLoginModal();
                      }
                    }}
                    placeholder="例如：123456789:AAHxxxxxxxxxxxxxxx"
                    className="tp-input font-mono-code w-full"
                    style={{ fontSize: 12.5 }}
                  />
                </label>
                <p className="m-0" style={{ fontSize: 11.5, lineHeight: 1.5, color: "var(--ink-tertiary)" }}>
                  提交后会实时调用 Telegram getMe 验证 Token 有效性。验证通过后，将此 Bot 拉入群聊或直接私聊它，3pace 成员即可通过 <code className="font-mono-code">im_read_messages</code> 读取最新消息。
                </p>
              </div>
            ) : null}

            {modalError ? (
              <div
                className="rounded-[10px] px-3 py-2"
                style={{
                  background: "color-mix(in srgb, var(--status-danger) 8%, transparent)",
                  border: "0.5px solid color-mix(in srgb, var(--status-danger) 28%, transparent)",
                  fontSize: 12,
                  fontWeight: 400,
                  color: "var(--status-danger)",
                }}
              >
                {modalError}
              </div>
            ) : null}
          </div>
        ) : null}
      </Modal>
    </div>
  );
}

interface SkillSecurityFinding {
  severity: string;
  category: string;
  title: string;
  evidence: string;
  line?: number;
}

interface SkillSecurityReport {
  score: number;
  riskLevel: "safe" | "low" | "medium" | "high" | "critical";
  scannedAt: number;
  summary: string;
  findings: SkillSecurityFinding[];
}

const CURATED_SKILL_PRESETS: ReadonlyArray<{
  id: string;
  name: string;
  description: string;
  category: string;
  prompt: string;
}> = [
  {
    id: "curated_code_review_guard",
    name: "代码审查与安全审计",
    description: "逐行核查类型安全、越权漏洞、密钥泄露与边界回归风险",
    category: "代码审查",
    prompt:
      "# 代码审查与安全审计\n\n1. 检查输入校验、权限边界与敏感数据脱敏。\n2. 识别潜在空指针、竞态条件与未处理异常。\n3. 输出按严重级别排序的修改清单与最小修复建议。",
  },
  {
    id: "curated_arch_plan",
    name: "系统架构与拆解评审",
    description: "先收敛需求边界与模块契约，再给出低耦合实施方案",
    category: "架构规划",
    prompt:
      "# 系统架构与拆解评审\n\n1. 明确核心目标、非目标与约束条件。\n2. 划分模块职责、接口契约与数据流。\n3. 列出关键权衡、回滚策略与验证步骤。",
  },
  {
    id: "curated_tdd_loop",
    name: "测试驱动开发 (TDD)",
    description: "红灯编写失败测试，绿灯最小实现，随后安全重构",
    category: "测试验收",
    prompt:
      "# 测试驱动开发 (TDD)\n\n1. 先写出覆盖主路径与边界条件的失败测试用例。\n2. 编写刚好通过测试的最小实现代码。\n3. 在测试全绿的前提下重构并消除重复。",
  },
  {
    id: "curated_root_cause_debug",
    name: "根因排查与调试",
    description: "基于真实调用链与复现证据定位根因，避免盲目猜测",
    category: "排查调试",
    prompt:
      "# 根因排查与调试\n\n1. 复现问题并收集完整错误日志与上下文。\n2. 沿真实数据流逐层缩小假设范围，验证唯一根因。\n3. 实施最小侵入修复并补充防回归验证。",
  },
  {
    id: "curated_prd_spec",
    name: "产品规格与 PRD 编写",
    description: "结构化输出背景、用户流程、状态流转与验收标准",
    category: "文档写作",
    prompt:
      "# 产品规格与 PRD 编写\n\n1. 清晰定义用户场景、痛点与成功指标。\n2. 补齐异常状态、空态与权限边界。\n3. 输出可直接用于研发评审的验收清单。",
  },
  {
    id: "curated_data_reconcile",
    name: "台账核对与调研总结",
    description: "多源数据交叉比对、差异标注与结论摘要输出",
    category: "调研运营",
    prompt:
      "# 台账核对与调研总结\n\n1. 统一口径与时间维度，逐项交叉核对原始数据。\n2. 明确标注差异项、缺失项与来源依据。\n3. 给出结构化摘要与后续跟进事项。",
  },
];

function getSecurityPillStyle(riskLevel: SkillSecurityReport["riskLevel"]): {
  labelPrefix: string;
  bg: string;
  color: string;
  border: string;
} {
  if (riskLevel === "safe" || riskLevel === "low") {
    return {
      labelPrefix: "安全",
      bg: "color-mix(in srgb, var(--status-online) 10%, transparent)",
      color: "var(--status-online)",
      border: "0.5px solid color-mix(in srgb, var(--status-online) 28%, transparent)",
    };
  }
  if (riskLevel === "medium") {
    return {
      labelPrefix: "中风险",
      bg: "color-mix(in srgb, var(--status-warning) 12%, transparent)",
      color: "var(--status-warning)",
      border: "0.5px solid color-mix(in srgb, var(--status-warning) 30%, transparent)",
    };
  }
  return {
    labelPrefix: "高危",
    bg: "color-mix(in srgb, var(--status-danger) 10%, transparent)",
    color: "var(--status-danger)",
    border: "0.5px solid color-mix(in srgb, var(--status-danger) 28%, transparent)",
  };
}

function formatFindingCategory(category: string): string {
  const key = category.toLowerCase();
  if (key.includes("prompt") || key.includes("injection")) return "提示词注入";
  if (key.includes("cred") || key.includes("secret") || key.includes("key") || key.includes("token")) return "凭证访问";
  if (key.includes("exec") || key.includes("cmd") || key.includes("shell") || key.includes("command")) return "命令执行";
  if (key.includes("exfil") || key.includes("network") || key.includes("url")) return "数据外传";
  if (key.includes("file") || key.includes("fs") || key.includes("path")) return "文件访问";
  return category || "安全项";
}

function formatFindingSeverity(severity: string): { label: string; color: string } {
  const s = severity.toLowerCase();
  if (s === "critical") return { label: "严重", color: "var(--status-danger)" };
  if (s === "high") return { label: "高危", color: "var(--status-danger)" };
  if (s === "medium") return { label: "中风险", color: "var(--status-warning)" };
  return { label: "低风险", color: "var(--ink-secondary)" };
}

function displayThinkingPresetName(preset: ThinkingModulePreset): string {
  if (isAllRoundDefaultPreset(preset)) return "全能默认";
  if (preset.isBuiltIn === false && preset.name?.trim()) return preset.name.trim();
  return formatPresetShortLabel(preset);
}

function countBoundPresetSkills(preset: ThinkingModulePreset, skills: SkillItem[]): number {
  const validIds = new Set(skills.map((s) => s.id));
  const seen = new Set<string>();
  for (const val of Object.values(preset.slotSkillMap ?? {})) {
    if (val && validIds.has(val)) seen.add(val);
  }
  return seen.size;
}

function SecurityFindingsList({ report }: { report: SkillSecurityReport }) {
  return (
    <div
      className="mt-2.5 flex flex-col gap-2 rounded-[10px] p-3"
      style={{
        background: "var(--bg-elevated)",
        border: "0.5px solid var(--edge-hairline)",
      }}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span style={{ fontSize: 11.5, fontWeight: 500, color: "var(--ink-primary)" }}>
          {report.summary || "安全扫描报告"}
        </span>
        <span className="tp-tabular" style={{ fontSize: 11, fontWeight: 400, color: "var(--ink-muted)" }}>
          {report.findings.length} 项发现 · 评分 {report.score}
        </span>
      </div>

      {report.findings.length === 0 ? (
        <div style={{ fontSize: 11.5, fontWeight: 400, color: "var(--ink-tertiary)" }}>
          未检测到提示词注入、凭证读取或高危命令执行风险。
        </div>
      ) : (
        <div className="flex flex-col gap-1.5">
          {report.findings.map((finding, idx) => {
            const sev = formatFindingSeverity(finding.severity);
            return (
              <div
                key={`${finding.category}-${finding.line ?? idx}-${idx}`}
                className="flex flex-col gap-1 rounded-[8px] px-2.5 py-2"
                style={{
                  background: "var(--bg-elevated)",
                  border: "0.5px solid var(--edge-hairline)",
                }}
              >
                <div className="flex flex-wrap items-center gap-1.5">
                  <span
                    className="rounded-full px-1.5 py-0.5"
                    style={{
                      fontSize: 10,
                      fontWeight: 500,
                      background: "var(--bg-subtle)",
                      color: sev.color,
                    }}
                  >
                    {sev.label}
                  </span>
                  <span
                    className="rounded-full px-1.5 py-0.5"
                    style={{
                      fontSize: 10,
                      fontWeight: 400,
                      background: "var(--bg-subtle)",
                      color: "var(--ink-secondary)",
                    }}
                  >
                    {formatFindingCategory(finding.category)}
                  </span>
                  <span style={{ fontSize: 11.5, fontWeight: 500, color: "var(--ink-primary)" }}>
                    {finding.title}
                  </span>
                  {typeof finding.line === "number" ? (
                    <span
                      className="font-mono-code tp-tabular ml-auto"
                      style={{ fontSize: 10.5, fontWeight: 400, color: "var(--ink-muted)" }}
                    >
                      L{finding.line}
                    </span>
                  ) : null}
                </div>
                {finding.evidence ? (
                  <code
                    className="font-mono-code block overflow-x-auto rounded-[6px] px-2 py-1"
                    style={{
                      fontSize: 11,
                      fontWeight: 400,
                      background: "var(--bg-subtle)",
                      color: "var(--ink-secondary)",
                    }}
                  >
                    {finding.evidence}
                  </code>
                ) : null}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

function MinimalThinkingAndSkillsPanel({
  onEditSkill,
  onOpenCreateSkill,
  onShareSkill,
}: {
  onEditSkill: (skill: SkillItem) => void;
  onOpenCreateSkill: (category?: string | null) => void;
  onShareSkill: (skill: SkillItem) => void;
}) {
  const { snapshot, refreshSnapshot } = useAppState();
  const skills = snapshot.skills ?? [];
  const presets = snapshot.thinkingPresets ?? [];
  const customCategories = useMemo(
    () =>
      Array.from(
        new Set(
          (snapshot.customThinkingCategories ?? [])
            .map((c) => normalizeThinkingCategory(c))
            .filter(Boolean),
        ),
      ),
    [snapshot.customThinkingCategories],
  );
  const categories = useMemo(
    () => deriveThinkingCategories(skills, presets, customCategories),
    [skills, presets, customCategories],
  );

  const rawActiveId = snapshot.activeThinkingPresetId ?? null;
  const isNoneActive = !rawActiveId || rawActiveId === "none";

  // Thinking preset actions & clean white modal editor state
  const [presetBusyId, setPresetBusyId] = useState<string | null>(null);
  const [confirmDeletePresetId, setConfirmDeletePresetId] = useState<string | null>(null);
  const [presetModalOpen, setPresetModalOpen] = useState(false);
  const [editingPresetId, setEditingPresetId] = useState<string | null>(null);
  const [presetNameDraft, setPresetNameDraft] = useState("");
  const [presetDescDraft, setPresetDescDraft] = useState("");
  const [presetSlotsDraft, setPresetSlotsDraft] = useState<Record<string, string | null>>({});
  const [savingPresetModal, setSavingPresetModal] = useState(false);

  // Skills Library filter, search, toggle, delete, security scan state
  const [skillQuery, setSkillQuery] = useState("");
  const [skillFilter, setSkillFilter] = useState<string>("all");
  const [togglingSkillId, setTogglingSkillId] = useState<string | null>(null);
  const [confirmDeleteSkillId, setConfirmDeleteSkillId] = useState<string | null>(null);
  const [deletingSkillId, setDeletingSkillId] = useState<string | null>(null);
  const [scanningSkillId, setScanningSkillId] = useState<string | null>(null);
  const [scanReports, setScanReports] = useState<Record<string, SkillSecurityReport>>({});
  const [expandedReportIds, setExpandedReportIds] = useState<Record<string, boolean>>({});
  const [scanErrorById, setScanErrorById] = useState<Record<string, string>>({});

  // One-click Install Skill modal state
  const [installModalOpen, setInstallModalOpen] = useState(false);
  const [installUrl, setInstallUrl] = useState("");
  const [selectedPresetId, setSelectedPresetId] = useState<string | null>(null);
  const [installingSkill, setInstallingSkill] = useState(false);
  const [installError, setInstallError] = useState<string | null>(null);
  const [blockedReport, setBlockedReport] = useState<SkillSecurityReport | null>(null);

  const allRoundPreset = useMemo(
    () => presets.find((p) => isAllRoundDefaultPreset(p)) ?? null,
    [presets],
  );
  const orderedPresets = useMemo(() => {
    const others = presets.filter((p) => p.id !== allRoundPreset?.id);
    return allRoundPreset ? [allRoundPreset, ...others] : others;
  }, [presets, allRoundPreset]);

  const activeCategoryPills = useMemo(() => {
    const counts = new Map<string, number>();
    for (const s of skills) {
      const cat = normalizeThinkingCategory(s.category);
      if (cat) counts.set(cat, (counts.get(cat) ?? 0) + 1);
    }
    return categories.filter((c) => (counts.get(c) ?? 0) > 0);
  }, [skills, categories]);

  const filteredSkills = useMemo(() => {
    const q = skillQuery.trim().toLowerCase();
    return skills.filter((s) => {
      const cat = normalizeThinkingCategory(s.category);
      if (skillFilter === "installed" && !s.installed) return false;
      if (skillFilter === "manual" && cat) return false;
      if (skillFilter.startsWith("cat:") && cat !== skillFilter.slice(4)) return false;
      if (!q) return true;
      return (
        formatSkillDisplayName(s.name).toLowerCase().includes(q) ||
        s.slug.toLowerCase().includes(q) ||
        formatSkillDescription(s.description).toLowerCase().includes(q) ||
        cat.toLowerCase().includes(q)
      );
    });
  }, [skills, skillQuery, skillFilter]);

  const handleToggleActivePreset = async (presetId: string | null) => {
    setPresetBusyId(presetId ?? "__none__");
    try {
      const ok = await desktopApi.saveThinkingPresets({
        presets,
        activeThinkingPresetId: presetId,
        customThinkingCategories: customCategories,
      });
      if (!ok) {
        window.alert("切换思考方案失败，请检查本机服务连接");
        return;
      }
      await refreshSnapshot();
    } finally {
      setPresetBusyId(null);
    }
  };

  const openPresetModal = (preset: ThinkingModulePreset | null) => {
    if (preset) {
      setEditingPresetId(preset.id);
      setPresetNameDraft(displayThinkingPresetName(preset));
      setPresetDescDraft(formatPresetDescription(preset) || "");
      const slots: Record<string, string | null> = {};
      for (const cat of categories) {
        slots[cat] = resolvePresetSlotSkillId(preset.slotSkillMap, cat);
      }
      setPresetSlotsDraft(slots);
    } else {
      setEditingPresetId(null);
      setPresetNameDraft("");
      setPresetDescDraft("");
      const slots: Record<string, string | null> = {};
      for (const cat of BUILT_IN_THINKING_CATEGORIES) {
        const matched =
          skills.find((s) => normalizeThinkingCategory(s.category) === cat && s.installed) ?? null;
        slots[cat] = matched?.id ?? null;
      }
      setPresetSlotsDraft(slots);
    }
    setPresetModalOpen(true);
  };

  const handleSavePresetModal = async () => {
    const cleanName = presetNameDraft.trim();
    if (!cleanName || savingPresetModal) return;
    setSavingPresetModal(true);
    try {
      const now = Date.now();
      let nextPresets: ThinkingModulePreset[];
      let nextActiveId = rawActiveId;

      if (editingPresetId) {
        nextPresets = presets.map((p) =>
          p.id === editingPresetId
            ? {
                ...p,
                name: cleanName,
                description: presetDescDraft.trim(),
                slotSkillMap: { ...presetSlotsDraft },
                updatedAt: now,
              }
            : p,
        );
      } else {
        const created: ThinkingModulePreset = {
          id: `tp_preset_${now.toString(36)}`,
          name: cleanName,
          description: presetDescDraft.trim() || "自定义聊天工作流思考组合",
          slotSkillMap: { ...presetSlotsDraft },
          isBuiltIn: false,
          updatedAt: now,
        };
        nextPresets = [...presets, created];
        nextActiveId = created.id;
      }

      const ok = await desktopApi.saveThinkingPresets({
        presets: nextPresets,
        activeThinkingPresetId: nextActiveId,
        customThinkingCategories: customCategories,
      });
      if (!ok) {
        window.alert("保存思考方案失败，请检查本机服务连接");
        return;
      }
      await refreshSnapshot();
      setPresetModalOpen(false);
    } finally {
      setSavingPresetModal(false);
    }
  };

  const handleDeletePreset = async (presetId: string) => {
    setPresetBusyId(presetId);
    try {
      const remaining = presets.filter((p) => p.id !== presetId);
      const nextActiveId = rawActiveId === presetId ? null : rawActiveId;
      const ok = await desktopApi.saveThinkingPresets({
        presets: remaining,
        activeThinkingPresetId: nextActiveId,
        customThinkingCategories: customCategories,
      });
      if (!ok) {
        window.alert("删除思考方案失败，请检查本机服务连接");
        return;
      }
      setConfirmDeletePresetId(null);
      await refreshSnapshot();
    } finally {
      setPresetBusyId(null);
    }
  };

  const handleToggleSkill = async (skill: SkillItem, nextInstalled: boolean) => {
    if (togglingSkillId === skill.id) return;
    setTogglingSkillId(skill.id);
    try {
      await desktopApi.toggleSkill(skill.id, nextInstalled);
      await refreshSnapshot();
    } finally {
      setTogglingSkillId(null);
    }
  };

  const handleDeleteSkill = async (skillId: string) => {
    if (deletingSkillId) return;
    setDeletingSkillId(skillId);
    try {
      const ok = await desktopApi.deleteSkill(skillId);
      if (ok) {
        setConfirmDeleteSkillId(null);
        await refreshSnapshot();
      }
    } finally {
      setDeletingSkillId(null);
    }
  };

  const handleScanSkill = async (skillId: string) => {
    if (scanningSkillId) return;
    setScanningSkillId(skillId);
    setScanErrorById((prev) => {
      const next = { ...prev };
      delete next[skillId];
      return next;
    });
    try {
      const res = await desktopApi.scanSkillSecurity(skillId);
      if (res.ok && res.report) {
        setScanReports((prev) => ({ ...prev, [skillId]: res.report! }));
        if (res.report.findings.length > 0 || res.report.riskLevel !== "safe") {
          setExpandedReportIds((prev) => ({ ...prev, [skillId]: true }));
        }
      } else {
        setScanErrorById((prev) => ({ ...prev, [skillId]: res.error || "安全扫描失败，请稍后重试" }));
      }
    } finally {
      setScanningSkillId(null);
    }
  };

  const openInstallModal = () => {
    setInstallUrl("");
    setSelectedPresetId(null);
    setInstallError(null);
    setBlockedReport(null);
    setInstallModalOpen(true);
  };

  const handleRunInstallSkill = async (force = false) => {
    const cleanUrl = installUrl.trim();
    const chosenPreset = selectedPresetId
      ? CURATED_SKILL_PRESETS.find((p) => p.id === selectedPresetId) ?? null
      : null;

    if (!cleanUrl && !chosenPreset) {
      setInstallError("请粘贴 GitHub / SKILL.md 链接，或选择一个精选技能预设");
      return;
    }

    setInstallingSkill(true);
    setInstallError(null);
    if (!force) setBlockedReport(null);

    try {
      const payload = cleanUrl
        ? { url: cleanUrl, force }
        : {
            presetId: chosenPreset!.id,
            name: chosenPreset!.name,
            description: chosenPreset!.description,
            prompt: chosenPreset!.prompt,
            force,
          };

      const res = await desktopApi.installSkill(payload);
      if (res.blocked && res.report) {
        setBlockedReport(res.report);
        setInstallError(res.error || "安全扫描拦截：检测到高危风险，请确认后再决定是否安装");
        return;
      }
      if (!res.ok) {
        setInstallError(res.error || "安装技能失败，请检查链接后重试");
        return;
      }
      if (res.skill?.id && res.report) {
        setScanReports((prev) => ({ ...prev, [res.skill.id]: res.report! }));
      }
      await refreshSnapshot();
      setInstallModalOpen(false);
    } finally {
      setInstallingSkill(false);
    }
  };

  return (
    <div className="mx-auto flex w-full max-w-[960px] flex-col gap-7 pt-2">
      {/* Clear 1-line distinction banner */}
      <div
        className="flex flex-wrap items-center justify-between gap-3 rounded-[12px] px-4 py-2.5"
        style={{
          background: "var(--bg-elevated)",
          border: "0.5px solid var(--edge-hairline)",
        }}
      >
        <span style={{ fontSize: 12.5, fontWeight: 400, color: "var(--ink-secondary)" }}>
          思考模块仅强化思考深度与行事纪律，不再限制可调用的技能范围；所有已启用技能对全部机器人开放按需调用，也可输入 <code className="font-mono-code">/</code> 手动指定
        </span>
        <button
          type="button"
          disabled={presetBusyId !== null}
          onClick={() => void handleToggleActivePreset(null)}
          className="tp-press shrink-0 rounded-full px-2.5 py-1 transition-colors"
          style={{
            fontSize: 11.5,
            fontWeight: isNoneActive ? 500 : 400,
            background: isNoneActive ? "var(--ink-primary)" : "var(--bg-subtle)",
            color: isNoneActive ? "var(--bg-canvas)" : "var(--ink-secondary)",
            border: "0.5px solid var(--edge-hairline)",
          }}
        >
          {isNoneActive ? "当前：仅手动 / 调用" : "切换为仅手动调用"}
        </button>
      </div>

      {/* Section 1: 思考模块与预设 */}
      <section className="flex flex-col gap-3">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="flex flex-col gap-1">
            <div className="flex items-baseline gap-2">
              <h2 style={{ fontSize: 15, fontWeight: 500, color: "var(--ink-primary)", margin: 0 }}>
                思考模块与预设
              </h2>
              <span className="tp-tabular" style={{ fontSize: 12, fontWeight: 400, color: "var(--ink-muted)" }}>
                {orderedPresets.length} 套方案
              </span>
            </div>
            <p className="m-0" style={{ fontSize: 12, fontWeight: 400, color: "var(--ink-muted)" }}>
              思考模块仅强化思考深度与行事纪律，不再限制可调用的技能范围；所有已启用技能对全部机器人开放按需调用。
            </p>
          </div>
          <Button size="xs" variant="secondary" onClick={() => openPresetModal(null)}>
            <Plus size={12} />
            <span>新建思考模块</span>
          </Button>
        </div>

        {orderedPresets.length === 0 ? (
          <div
            className="rounded-[14px] px-5 py-6 text-center"
            style={{
              background: "var(--bg-elevated)",
              border: "0.5px dashed var(--edge-hairline)",
              fontSize: 12.5,
              fontWeight: 400,
              color: "var(--ink-muted)",
            }}
          >
            暂无思考模块方案，点击右上角「新建思考模块」组合你的聊天工作流策略。
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {orderedPresets.map((preset) => {
              const active = !isNoneActive && rawActiveId === preset.id;
              const isBuiltInDefault = isAllRoundDefaultPreset(preset);
              const boundCount = countBoundPresetSkills(preset, skills);
              const label = displayThinkingPresetName(preset);
              const desc = formatPresetDescription(preset) || "按场景自动装载绑定的思考技能";
              const isBusy = presetBusyId === preset.id;
              const confirmingDelete = confirmDeletePresetId === preset.id;

              return (
                <div
                  key={preset.id}
                  onClick={() => openPresetModal(preset)}
                  role="button"
                  tabIndex={0}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      openPresetModal(preset);
                    }
                  }}
                  className="flex cursor-pointer flex-col justify-between gap-3 rounded-[14px] p-4 text-left transition-all hover:shadow-[var(--shadow-float)]"
                  style={{
                    background: "var(--bg-elevated)",
                    border: active
                      ? "0.5px solid var(--ink-primary)"
                      : "0.5px solid var(--edge-hairline)",
                  }}
                >
                  <div className="flex flex-col gap-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <span
                        className="truncate"
                        style={{ fontSize: 13.5, fontWeight: 500, color: "var(--ink-primary)" }}
                      >
                        {label}
                      </span>
                      {active ? (
                        <span
                          className="inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5"
                          style={{
                            fontSize: 10.5,
                            fontWeight: 500,
                            background: "var(--ink-primary)",
                            color: "var(--bg-canvas)",
                          }}
                        >
                          <Check size={10} strokeWidth={2.4} />
                          <span>使用中</span>
                        </span>
                      ) : null}
                    </div>

                    <p
                      className="m-0 line-clamp-1"
                      style={{ fontSize: 12, fontWeight: 400, color: "var(--ink-tertiary)" }}
                    >
                      {desc}
                    </p>

                    <div
                      className="tp-tabular"
                      style={{ fontSize: 11.5, fontWeight: 400, color: "var(--ink-muted)" }}
                    >
                      已绑定 {boundCount} 个技能
                    </div>
                  </div>

                  <div
                    className="flex items-center justify-between gap-1.5 pt-2.5"
                    style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
                    onClick={(e) => e.stopPropagation()}
                  >
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => void handleToggleActivePreset(active ? null : preset.id)}
                      className="tp-press rounded-full px-2.5 py-1 transition-colors"
                      style={{
                        fontSize: 11,
                        fontWeight: 500,
                        background: active ? "var(--bg-subtle)" : "var(--ink-primary)",
                        color: active ? "var(--ink-secondary)" : "var(--bg-canvas)",
                        border: "0.5px solid var(--edge-hairline)",
                      }}
                    >
                      {active ? "停用" : "启用"}
                    </button>

                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => openPresetModal(preset)}
                        className="tp-press inline-flex items-center gap-1 rounded-full px-2 py-1 transition-colors hover:bg-[var(--bg-subtle)]"
                        style={{
                          fontSize: 11,
                          fontWeight: 400,
                          color: "var(--ink-secondary)",
                        }}
                      >
                        <Pencil size={11} />
                        <span>编辑</span>
                      </button>

                      {!isBuiltInDefault ? (
                        confirmingDelete ? (
                          <div className="flex items-center gap-1">
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => void handleDeletePreset(preset.id)}
                              className="tp-press rounded-full px-2 py-0.5"
                              style={{
                                fontSize: 10.5,
                                fontWeight: 500,
                                background: "color-mix(in srgb, var(--status-danger) 12%, transparent)",
                                color: "var(--status-danger)",
                              }}
                            >
                              确认
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDeletePresetId(null)}
                              className="tp-press rounded-full px-1.5 py-0.5"
                              style={{ fontSize: 10.5, fontWeight: 400, color: "var(--ink-muted)" }}
                            >
                              取消
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            aria-label={`删除 ${label}`}
                            onClick={() => setConfirmDeletePresetId(preset.id)}
                            className="tp-press inline-flex h-6 w-6 items-center justify-center rounded-full transition-colors hover:bg-[var(--bg-subtle)]"
                            style={{ color: "var(--ink-muted)" }}
                          >
                            <Trash2 size={11.5} />
                          </button>
                        )
                      ) : null}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Section 2: 技能库 */}
      <section className="flex flex-col gap-3.5">
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex items-baseline gap-2">
            <h2 style={{ fontSize: 15, fontWeight: 500, color: "var(--ink-primary)", margin: 0 }}>
              技能库
            </h2>
            <span className="tp-tabular" style={{ fontSize: 12, fontWeight: 400, color: "var(--ink-muted)" }}>
              共 {skills.length} 个技能
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button size="xs" variant="secondary" onClick={() => onOpenCreateSkill(null)}>
              <Pencil size={12} />
              <span>手动编写</span>
            </Button>
            <Button size="xs" variant="primary" onClick={openInstallModal}>
              <Plus size={12.5} />
              <span>一键安装技能</span>
            </Button>
          </div>
        </div>

        {/* Search + Filter Strip */}
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex flex-wrap items-center gap-1.5">
            {(
              [
                ["all", "全部"],
                ["installed", "已启用"],
                ["manual", "仅 / 调用"],
              ] as const
            ).map(([key, label]) => {
              const active = skillFilter === key;
              return (
                <button
                  key={key}
                  type="button"
                  onClick={() => setSkillFilter(key)}
                  className={`tp-chip${active ? " tp-is-active" : ""}`}
                  style={{ fontSize: 11.5, fontWeight: active ? 500 : 400 }}
                >
                  {label}
                </button>
              );
            })}
            {activeCategoryPills.slice(0, 5).map((cat) => {
              const key = `cat:${cat}`;
              const active = skillFilter === key;
              return (
                <button
                  key={key}
                  type="button"
                  onClick={() => setSkillFilter(key)}
                  className={`tp-chip${active ? " tp-is-active" : ""}`}
                  style={{ fontSize: 11.5, fontWeight: active ? 500 : 400 }}
                >
                  {cat}
                </button>
              );
            })}
          </div>

          <div
            className="flex h-[30px] w-full items-center gap-1.5 rounded-full px-3 sm:w-[216px]"
            style={{ background: "var(--bg-subtle)", border: "0.5px solid var(--edge-hairline)" }}
          >
            <Search size={12.5} style={{ color: "var(--ink-muted)", flexShrink: 0 }} />
            <input
              type="text"
              value={skillQuery}
              onChange={(e) => setSkillQuery(e.target.value)}
              placeholder="搜索技能名称或 /标识…"
              className="min-w-0 flex-1 bg-transparent outline-none"
              style={{ fontSize: 12, fontWeight: 400, color: "var(--ink-primary)" }}
            />
            {skillQuery ? (
              <button
                type="button"
                aria-label="清空搜索"
                onClick={() => setSkillQuery("")}
                className="inline-flex h-4 w-4 items-center justify-center rounded-full"
                style={{ color: "var(--ink-muted)" }}
              >
                <X size={11} />
              </button>
            ) : null}
          </div>
        </div>

        {/* Skills Card Grid */}
        {filteredSkills.length === 0 ? (
          <div
            className="rounded-[14px] px-5 py-8 text-center"
            style={{
              background: "var(--bg-elevated)",
              border: "0.5px dashed var(--edge-hairline)",
              fontSize: 12.5,
              fontWeight: 400,
              color: "var(--ink-muted)",
            }}
          >
            {skillQuery || skillFilter !== "all" ? "没有匹配的技能" : "暂无技能，点击右上角「+ 一键安装技能」快速添加"}
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            {filteredSkills.map((skill) => {
              const displayName = formatSkillDisplayName(skill.name);
              const displayDesc = formatSkillDescription(skill.description);
              const cat = normalizeThinkingCategory(skill.category);
              const report = scanReports[skill.id];
              const isExpanded = Boolean(expandedReportIds[skill.id]);
              const isScanning = scanningSkillId === skill.id;
              const scanErr = scanErrorById[skill.id];
              const canDelete = !skill.isSuperpowerPreset;
              const confirmingDelete = confirmDeleteSkillId === skill.id;
              const isDeleting = deletingSkillId === skill.id;
              const usageCount = typeof skill.usageCount === "number" && skill.usageCount > 0 ? skill.usageCount : 0;

              return (
                <div
                  key={skill.id}
                  className="flex flex-col justify-between gap-3 rounded-[14px] p-4"
                  style={{
                    background: "var(--bg-elevated)",
                    border: "0.5px solid var(--edge-hairline)",
                  }}
                >
                  <div className="flex flex-col gap-2">
                    <div className="flex items-start justify-between gap-2.5">
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span
                            className="truncate"
                            style={{ fontSize: 13.5, fontWeight: 500, color: "var(--ink-primary)" }}
                          >
                            {displayName}
                          </span>
                          <span
                            className="font-mono-code rounded-full px-1.5 py-0.5"
                            style={{
                              fontSize: 10.5,
                              fontWeight: 400,
                              background: "var(--bg-subtle)",
                              color: "var(--ink-tertiary)",
                            }}
                          >
                            /{skill.slug}
                          </span>
                          {cat ? (
                            <span
                              className="rounded-full px-1.5 py-0.5"
                              style={{
                                fontSize: 10.5,
                                fontWeight: 400,
                                background: "var(--bg-panel)",
                                border: "0.5px solid var(--edge-hairline)",
                                color: "var(--ink-secondary)",
                              }}
                            >
                              {cat}
                            </span>
                          ) : null}
                          <span
                            className="tp-tabular rounded-full px-1.5 py-0.5"
                            style={{
                              fontSize: 10.5,
                              fontWeight: 400,
                              background: usageCount > 0 ? "var(--bg-subtle)" : "transparent",
                              color: usageCount > 0 ? "var(--ink-secondary)" : "var(--ink-muted)",
                            }}
                            title={
                              skill.lastUsedAt
                                ? `最近调用：${new Date(skill.lastUsedAt).toLocaleString()}`
                                : "尚未被自动匹配或调用"
                            }
                          >
                            {usageCount > 0 ? `已调用 ${usageCount} 次` : "未调用"}
                          </span>
                        </div>
                      </div>

                      <Switch
                        checked={skill.installed}
                        disabled={togglingSkillId === skill.id}
                        onChange={(next) => void handleToggleSkill(skill, next)}
                      />
                    </div>

                    {displayDesc ? (
                      <p
                        className="m-0 line-clamp-2"
                        style={{ fontSize: 12, fontWeight: 400, lineHeight: 1.5, color: "var(--ink-tertiary)" }}
                      >
                        {displayDesc}
                      </p>
                    ) : null}

                    {/* NVIDIA-style Security Score Pill & Expandable Findings Report */}
                    {report ? (() => {
                      const pill = getSecurityPillStyle(report.riskLevel);
                      return (
                        <div>
                          <button
                            type="button"
                            onClick={() =>
                              setExpandedReportIds((prev) => ({ ...prev, [skill.id]: !prev[skill.id] }))
                            }
                            className="tp-press inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5"
                            style={{
                              fontSize: 11,
                              fontWeight: 500,
                              background: pill.bg,
                              color: pill.color,
                              border: pill.border,
                            }}
                          >
                            {report.riskLevel === "safe" || report.riskLevel === "low" ? (
                              <ShieldCheck size={11.5} />
                            ) : (
                              <ShieldAlert size={11.5} />
                            )}
                            <span className="tp-tabular">
                              {pill.labelPrefix} {report.score}分
                            </span>
                            {isExpanded ? <ChevronUp size={11} /> : <ChevronDown size={11} />}
                          </button>

                          {isExpanded ? <SecurityFindingsList report={report} /> : null}
                        </div>
                      );
                    })() : null}

                    {scanErr ? (
                      <div style={{ fontSize: 11.5, fontWeight: 400, color: "var(--status-danger)" }}>
                        {scanErr}
                      </div>
                    ) : null}
                  </div>

                  {/* Card Footer Actions */}
                  <div
                    className="flex flex-wrap items-center justify-between gap-2 pt-2.5"
                    style={{ borderTop: "0.5px solid var(--edge-hairline)" }}
                  >
                    <button
                      type="button"
                      disabled={isScanning}
                      onClick={() => void handleScanSkill(skill.id)}
                      className="tp-press inline-flex items-center gap-1 rounded-full px-2.5 py-1 transition-colors hover:bg-[var(--bg-hover)] disabled:opacity-50"
                      style={{
                        fontSize: 11,
                        fontWeight: 500,
                        background: "var(--bg-subtle)",
                        border: "0.5px solid var(--edge-hairline)",
                        color: "var(--ink-primary)",
                      }}
                    >
                      {isScanning ? (
                        <Loader2 size={11} className="animate-spin" />
                      ) : (
                        <ShieldCheck size={11.5} />
                      )}
                      <span>{isScanning ? "扫描中…" : "安全扫描"}</span>
                    </button>

                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => onEditSkill(skill)}
                        className="tp-press inline-flex items-center gap-1 rounded-full px-2 py-1 transition-colors hover:bg-[var(--bg-subtle)]"
                        style={{ fontSize: 11, fontWeight: 400, color: "var(--ink-secondary)" }}
                      >
                        <Pencil size={11} />
                        <span>编辑</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => onShareSkill(skill)}
                        className="tp-press inline-flex items-center gap-1 rounded-full px-2 py-1 transition-colors hover:bg-[var(--bg-subtle)]"
                        style={{ fontSize: 11, fontWeight: 400, color: "var(--ink-secondary)" }}
                      >
                        <Share2 size={11} />
                        <span>分享</span>
                      </button>

                      {canDelete ? (
                        confirmingDelete ? (
                          <div className="flex items-center gap-1">
                            <button
                              type="button"
                              disabled={isDeleting}
                              onClick={() => void handleDeleteSkill(skill.id)}
                              className="tp-press rounded-full px-2 py-0.5"
                              style={{
                                fontSize: 10.5,
                                fontWeight: 500,
                                background: "color-mix(in srgb, var(--status-danger) 12%, transparent)",
                                color: "var(--status-danger)",
                              }}
                            >
                              {isDeleting ? "删除中…" : "确认删除"}
                            </button>
                            <button
                              type="button"
                              disabled={isDeleting}
                              onClick={() => setConfirmDeleteSkillId(null)}
                              className="tp-press rounded-full px-1.5 py-0.5"
                              style={{ fontSize: 10.5, fontWeight: 400, color: "var(--ink-muted)" }}
                            >
                              取消
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            aria-label={`删除 ${displayName}`}
                            onClick={() => setConfirmDeleteSkillId(skill.id)}
                            className="tp-press inline-flex items-center gap-1 rounded-full px-2 py-1 transition-colors hover:bg-[var(--bg-subtle)]"
                            style={{ fontSize: 11, fontWeight: 400, color: "var(--ink-muted)" }}
                          >
                            <Trash2 size={11} />
                            <span>删除</span>
                          </button>
                        )
                      ) : null}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Clean White Modal Editor for Thinking Modules */}
      <Modal
        open={presetModalOpen}
        onClose={() => {
          if (!savingPresetModal) setPresetModalOpen(false);
        }}
        title={editingPresetId ? "编辑思考模块" : "新建思考模块"}
        subtitle="按场景选择自动装载的技能策略，保存后可在聊天工作流中一键切换。"
        footer={
          <>
            <Button variant="ghost" disabled={savingPresetModal} onClick={() => setPresetModalOpen(false)}>
              取消
            </Button>
            <Button
              variant="primary"
              disabled={!presetNameDraft.trim() || savingPresetModal}
              onClick={() => void handleSavePresetModal()}
            >
              {savingPresetModal ? "保存中…" : "保存方案"}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-4">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label className="flex flex-col gap-1">
              <span style={{ fontSize: 12, fontWeight: 500, color: "var(--ink-secondary)" }}>模块名称</span>
              <input
                type="text"
                value={presetNameDraft}
                onChange={(e) => setPresetNameDraft(e.target.value)}
                placeholder="例如：全栈交付模式"
                className="tp-input w-full"
                style={{ fontSize: 12.5 }}
              />
            </label>
            <label className="flex flex-col gap-1">
              <span style={{ fontSize: 12, fontWeight: 500, color: "var(--ink-secondary)" }}>一句话简介</span>
              <input
                type="text"
                value={presetDescDraft}
                onChange={(e) => setPresetDescDraft(e.target.value)}
                placeholder="简要说明适用场景"
                className="tp-input w-full"
                style={{ fontSize: 12.5 }}
              />
            </label>
          </div>

          <div className="flex flex-col gap-2">
            <span style={{ fontSize: 12, fontWeight: 500, color: "var(--ink-secondary)" }}>
              场景槽位技能绑定
            </span>
            <div
              className="flex max-h-[280px] flex-col divide-y overflow-y-auto rounded-[12px]"
              style={{
                background: "var(--bg-elevated)",
                border: "0.5px solid var(--edge-hairline)",
                borderColor: "var(--edge-hairline)",
              }}
            >
              {categories.map((cat) => {
                const catSkills = skills.filter((s) => normalizeThinkingCategory(s.category) === cat);
                const currentVal = presetSlotsDraft[cat] ?? "";
                return (
                  <div
                    key={cat}
                    className="flex items-center justify-between gap-3 px-3.5 py-2"
                    style={{ borderColor: "var(--edge-hairline)" }}
                  >
                    <span style={{ fontSize: 12.5, fontWeight: 500, color: "var(--ink-primary)" }}>
                      {cat}
                    </span>
                    <select
                      value={currentVal}
                      onChange={(e) =>
                        setPresetSlotsDraft((prev) => ({
                          ...prev,
                          [cat]: e.target.value || null,
                        }))
                      }
                      className="tp-input h-7 max-w-[240px] flex-1 px-2"
                      style={{ fontSize: 12 }}
                    >
                      <option value="">不绑定</option>
                      {(catSkills.length > 0 ? catSkills : skills).map((s) => (
                        <option key={s.id} value={s.id}>
                          {formatSkillDisplayName(s.name)} (/{s.slug})
                        </option>
                      ))}
                    </select>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      </Modal>

      {/* Compact White Modal for One-Click Skill Install + Pre-Install Security Scan */}
      <Modal
        open={installModalOpen}
        onClose={() => {
          if (!installingSkill) setInstallModalOpen(false);
        }}
        title="一键安装技能"
        subtitle="粘贴 GitHub / SKILL.md 链接，或直接选择下方精选预设。安装前将自动执行安全扫描。"
        footer={
          blockedReport ? (
            <div className="flex w-full items-center justify-between gap-2">
              <span style={{ fontSize: 11.5, fontWeight: 400, color: "var(--status-danger)" }}>
                高危风险已拦截，仅在你完全信任来源时强制安装
              </span>
              <div className="flex items-center gap-2">
                <Button
                  variant="ghost"
                  disabled={installingSkill}
                  onClick={() => {
                    setBlockedReport(null);
                    setInstallError(null);
                  }}
                >
                  取消安装
                </Button>
                <Button
                  variant="danger"
                  disabled={installingSkill}
                  onClick={() => void handleRunInstallSkill(true)}
                >
                  {installingSkill ? <Loader2 size={12.5} className="animate-spin" /> : <ShieldAlert size={12.5} />}
                  <span>{installingSkill ? "强制安装中…" : "确认风险并强制安装"}</span>
                </Button>
              </div>
            </div>
          ) : (
            <>
              <Button variant="ghost" disabled={installingSkill} onClick={() => setInstallModalOpen(false)}>
                取消
              </Button>
              <Button
                variant="primary"
                disabled={installingSkill || (!installUrl.trim() && !selectedPresetId)}
                onClick={() => void handleRunInstallSkill(false)}
              >
                {installingSkill ? <Loader2 size={12.5} className="animate-spin" /> : <Download size={12.5} />}
                <span>{installingSkill ? "扫描并安装中…" : "一键安装"}</span>
              </Button>
            </>
          )
        }
      >
        <div className="flex flex-col gap-4">
          <label className="flex flex-col gap-1.5">
            <span style={{ fontSize: 12, fontWeight: 500, color: "var(--ink-secondary)" }}>
              GitHub 或 SKILL.md 链接
            </span>
            <input
              type="url"
              autoFocus
              value={installUrl}
              disabled={installingSkill}
              onChange={(e) => {
                setInstallUrl(e.target.value);
                if (e.target.value.trim()) setSelectedPresetId(null);
                setInstallError(null);
                setBlockedReport(null);
              }}
              placeholder="https://github.com/org/repo/blob/main/SKILL.md"
              className="tp-input w-full"
              style={{ fontSize: 12.5 }}
            />
          </label>

          <div className="flex flex-col gap-2">
            <span style={{ fontSize: 12, fontWeight: 500, color: "var(--ink-secondary)" }}>
              或选择精选技能预设
            </span>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {CURATED_SKILL_PRESETS.map((preset) => {
                const selected = !installUrl.trim() && selectedPresetId === preset.id;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    disabled={installingSkill}
                    onClick={() => {
                      setInstallUrl("");
                      setSelectedPresetId(selected ? null : preset.id);
                      setInstallError(null);
                      setBlockedReport(null);
                    }}
                    className="flex flex-col gap-1 rounded-[10px] p-3 text-left transition-colors hover:bg-[var(--bg-hover)]"
                    style={{
                      background: selected ? "var(--bg-subtle)" : "var(--bg-elevated)",
                      border: selected
                        ? "0.5px solid var(--ink-primary)"
                        : "0.5px solid var(--edge-hairline)",
                    }}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span style={{ fontSize: 12.5, fontWeight: 500, color: "var(--ink-primary)" }}>
                        {preset.name}
                      </span>
                      <span
                        className="rounded-full px-1.5 py-0.5"
                        style={{
                          fontSize: 10,
                          fontWeight: 400,
                          background: "var(--bg-panel)",
                          color: "var(--ink-tertiary)",
                        }}
                      >
                        {preset.category}
                      </span>
                    </div>
                    <span
                      className="line-clamp-1"
                      style={{ fontSize: 11.5, fontWeight: 400, color: "var(--ink-tertiary)" }}
                    >
                      {preset.description}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          {installError ? (
            <div
              className="rounded-[10px] px-3 py-2"
              style={{
                background: "color-mix(in srgb, var(--status-danger) 8%, transparent)",
                border: "0.5px solid color-mix(in srgb, var(--status-danger) 28%, transparent)",
                fontSize: 12,
                fontWeight: 400,
                color: "var(--status-danger)",
              }}
            >
              {installError}
            </div>
          ) : null}

          {blockedReport ? <SecurityFindingsList report={blockedReport} /> : null}
        </div>
      </Modal>
    </div>
  );
}

interface ShareConfirmationState {
  threadId: string;
  threadTitle: string;
  skillName: string;
}

export function StudioView() {
  const { snapshot, refreshSnapshot, openThread } = useAppState();
  const { locale, t } = useI18n();
  const isZh = locale === "zh-CN";
  const [tab, setTab] = useState<StudioTab>("apps");

  const [editorOpen, setEditorOpen] = useState(false);
  const [editingSkill, setEditingSkill] = useState<SkillItem | null>(null);
  const [initialCategory, setInitialCategory] = useState<string | null>(null);

  const [shareSkill, setShareSkill] = useState<SkillItem | null>(null);
  const [shareThreadId, setShareThreadId] = useState<string>("");
  const [shareQuery, setShareQuery] = useState<string>("");
  const [sharing, setSharing] = useState(false);
  const [shareError, setShareError] = useState<string | null>(null);
  const [shareConfirmed, setShareConfirmed] = useState<ShareConfirmationState | null>(null);
  const [inlineNotice, setInlineNotice] = useState<ShareConfirmationState | null>(null);
  const noticeTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (noticeTimerRef.current !== null) {
        window.clearTimeout(noticeTimerRef.current);
      }
    };
  }, []);

  const existingCategories = useMemo(
    () =>
      deriveThinkingCategories(
        snapshot.skills ?? [],
        snapshot.thinkingPresets ?? [],
        snapshot.customThinkingCategories ?? [],
      ),
    [snapshot.skills, snapshot.thinkingPresets, snapshot.customThinkingCategories],
  );

  const shareTargets = useMemo(() => {
    return snapshot.threads
      .filter((t) => t.kind === "friend_dm" || t.kind === "group")
      .sort((a, b) => {
        if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
        return (b.lastMessageAt ?? 0) - (a.lastMessageAt ?? 0);
      });
  }, [snapshot.threads]);

  const filteredShareTargets = useMemo(() => {
    const q = shareQuery.trim().toLowerCase();
    if (!q) return shareTargets;
    return shareTargets.filter((t) => {
      const kindText = t.kind === "group" ? "群聊 group" : "好友 私聊 dm";
      return (
        t.title.toLowerCase().includes(q) ||
        (t.subtitle ?? "").toLowerCase().includes(q) ||
        (t.projectName ?? "").toLowerCase().includes(q) ||
        kindText.includes(q)
      );
    });
  }, [shareTargets, shareQuery]);

  const effectiveShareThreadId = useMemo(() => {
    if (shareThreadId && shareTargets.some((t) => t.id === shareThreadId)) {
      return shareThreadId;
    }
    return filteredShareTargets[0]?.id ?? shareTargets[0]?.id ?? "";
  }, [shareThreadId, shareTargets, filteredShareTargets]);

  const openShareModal = (skill: SkillItem) => {
    setShareSkill(skill);
    setShareQuery("");
    setShareError(null);
    setShareConfirmed(null);
    setShareThreadId(shareTargets[0]?.id ?? "");
  };

  const closeShareModal = () => {
    if (sharing) return;
    setShareSkill(null);
    setShareError(null);
    setShareConfirmed(null);
  };

  const handleConfirmShare = async () => {
    const tid = effectiveShareThreadId;
    if (!shareSkill || !tid || sharing) return;
    const targetThread = shareTargets.find((t) => t.id === tid);
    const targetTitle = targetThread?.title || "目标会话";
    const cleanSkillName = formatSkillDisplayName(shareSkill.name);

    setSharing(true);
    setShareError(null);
    try {
      const res = await desktopApi.shareSkillToThread(shareSkill.id, tid);
      if (!res.ok) {
        setShareError(res.error || "发送技能卡片失败，请稍后重试");
        return;
      }
      await refreshSnapshot();
      const confirmed: ShareConfirmationState = {
        threadId: tid,
        threadTitle: targetTitle,
        skillName: cleanSkillName,
      };
      setShareConfirmed(confirmed);
      setInlineNotice(confirmed);
      if (noticeTimerRef.current !== null) {
        window.clearTimeout(noticeTimerRef.current);
      }
      noticeTimerRef.current = window.setTimeout(() => {
        setInlineNotice(null);
      }, 6500);
    } finally {
      setSharing(false);
    }
  };

  const handleOpenCreateSkill = (category: string | null = null) => {
    setEditingSkill(null);
    setInitialCategory(category ? normalizeThinkingCategory(category) || null : null);
    setEditorOpen(true);
  };

  const handleOpenEditSkill = (skill: SkillItem) => {
    setEditingSkill({
      ...skill,
      name: formatSkillDisplayName(skill.name),
      description: formatSkillDescription(skill.description),
      category: normalizeThinkingCategory(skill.category) || null,
    });
    setInitialCategory(null);
    setEditorOpen(true);
  };

  const shareSkillDisplayName = shareSkill ? formatSkillDisplayName(shareSkill.name) : "";
  const shareSkillDisplayDesc = shareSkill ? formatSkillDescription(shareSkill.description) : "";
  const shareSkillCategory = shareSkill ? normalizeThinkingCategory(shareSkill.category) : "";

  return (
    <div className="flex h-full w-full flex-col overflow-hidden bg-white text-[#18181B]">
      <header className="app-drag-region shrink-0 px-11 pt-9 pb-3 select-none">
        <div className="flex w-full flex-col">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <h1 className="app-no-drag m-0 text-[26px] leading-[1.15] font-semibold tracking-[-0.03em] text-[#18181B]">
              {t("nav.studio", "插件")}
            </h1>

            {inlineNotice ? (
              <div
                className="app-no-drag inline-flex items-center gap-2 rounded-full px-3 py-1.5"
                style={{
                  background: "var(--bg-elevated)",
                  border: "0.5px solid var(--edge-hairline)",
                  fontSize: 12,
                  fontWeight: 400,
                  color: "var(--ink-primary)",
                }}
              >
                <Check size={13} style={{ color: "var(--status-online)" }} className="shrink-0" />
                <span>已发送到 {inlineNotice.threadTitle}，好友可直接一键安装</span>
                <button
                  type="button"
                  onClick={() => {
                    const targetId = inlineNotice.threadId;
                    setInlineNotice(null);
                    openThread(targetId);
                  }}
                  className="tp-press inline-flex items-center gap-0.5 rounded-full px-2 py-0.5 transition-colors hover:bg-[var(--bg-hover)]"
                  style={{
                    fontSize: 11.5,
                    fontWeight: 500,
                    color: "var(--ink-secondary)",
                    border: "0.5px solid var(--edge-hairline)",
                  }}
                >
                  <span>查看会话</span>
                  <ArrowUpRight size={11} />
                </button>
                <button
                  type="button"
                  aria-label="关闭提示"
                  onClick={() => setInlineNotice(null)}
                  className="inline-flex h-4 w-4 items-center justify-center rounded-full hover:bg-[var(--bg-hover)]"
                  style={{ color: "var(--ink-muted)" }}
                >
                  <X size={11} />
                </button>
              </div>
            ) : null}
          </div>
          <p className="mt-1.5 m-0 text-[13px] font-normal text-[#71717A]">
            连接常用外部应用与本地服务，一页配置思考模块方案与自适应技能。
          </p>

          <div
            className="app-no-drag mt-5 flex items-center gap-6"
            style={{ borderBottom: "0.5px solid var(--edge-hairline)" }}
          >
            {(
              [
                ["apps", isZh ? "应用与插件" : t("studio.apps", "Apps & Plugins")],
                ["im_plugins", isZh ? "消息插件" : t("studio.im_plugins", "IM Plugins")],
                ["thinking", `${isZh ? "思考与技能" : t("studio.skills", "Skills")} (${snapshot.skills.length})`],
                ["export", isZh ? "导出配置" : "Export"],
              ] as const
            ).map(([val, label]) => (
              <button
                key={val}
                type="button"
                onClick={() => setTab(val)}
                className={`tp-tab${tab === val ? " tp-is-active" : ""}`}
                style={{ fontWeight: tab === val ? 500 : 400 }}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
      </header>

      <div className="w-full flex-1 overflow-y-auto px-11 pb-12">
        <div className="mx-auto w-full max-w-[960px]">
          {tab === "apps" ? <ConnectAppsPanel /> : null}

          {tab === "im_plugins" ? (
            <ImPluginsPanel
              initialPlugins={snapshot.imPlugins}
              onMutated={refreshSnapshot}
            />
          ) : null}

          {tab === "thinking" ? (
            <MinimalThinkingAndSkillsPanel
              onEditSkill={handleOpenEditSkill}
              onOpenCreateSkill={(category) => handleOpenCreateSkill(category ?? null)}
              onShareSkill={openShareModal}
            />
          ) : null}

          {tab === "export" ? <SelectiveExportPanel /> : null}
        </div>
      </div>

      <SkillEditorModal
        open={editorOpen}
        skill={editingSkill}
        initialCategory={initialCategory}
        existingCategories={existingCategories}
        onClose={() => setEditorOpen(false)}
        onSaved={refreshSnapshot}
      />

      <Modal
        open={Boolean(shareSkill)}
        onClose={closeShareModal}
        title={`分享技能「${shareSkillDisplayName}」`}
        subtitle="发送到好友私聊或群聊，对方点卡片即可一键安装。"
        footer={
          <div className="flex w-full items-center justify-between gap-2">
            {shareConfirmed ? (
              <Button
                variant="ghost"
                onClick={() => {
                  const tid = shareConfirmed.threadId;
                  setShareSkill(null);
                  setShareConfirmed(null);
                  openThread(tid);
                }}
              >
                <span>前往会话</span>
                <ArrowUpRight size={13} />
              </Button>
            ) : (
              <span style={{ fontSize: 11.5, fontWeight: 400, color: "var(--ink-muted)" }}>
                共 {shareTargets.length} 个好友与群聊会话
              </span>
            )}

            <div className="flex items-center gap-2">
              <Button variant="ghost" disabled={sharing} onClick={closeShareModal}>
                {shareConfirmed ? "完成" : "取消"}
              </Button>
              <Button
                variant="primary"
                disabled={sharing || !effectiveShareThreadId}
                onClick={() => void handleConfirmShare()}
              >
                {sharing ? <Loader2 size={13} className="animate-spin" /> : <Share2 size={13} />}
                <span>{sharing ? "发送中…" : "发送技能卡片"}</span>
              </Button>
            </div>
          </div>
        }
      >
        <div className="flex flex-col gap-3.5">
          {/* Compact Skill Preview Card */}
          {shareSkill ? (
            <div
              className="flex flex-col gap-1 rounded-[12px] px-3.5 py-2.5"
              style={{
                background: "var(--bg-elevated)",
                border: "0.5px solid var(--edge-hairline)",
              }}
            >
              <div className="flex flex-wrap items-center gap-1.5">
                <span style={{ fontSize: 13, fontWeight: 500, color: "var(--ink-primary)" }}>
                  {shareSkillDisplayName}
                </span>
                <span
                  className="font-mono-code rounded-full px-1.5 py-0.5"
                  style={{
                    fontSize: 10,
                    fontWeight: 400,
                    background: "var(--bg-card)",
                    border: "0.5px solid var(--edge-hairline)",
                    color: "var(--ink-muted)",
                  }}
                >
                  v{shareSkill.version || "1.0.0"}
                </span>
                {shareSkillCategory ? (
                  <span
                    className="rounded-full px-2 py-0.5"
                    style={{
                      fontSize: 10.5,
                      fontWeight: 400,
                      background: "var(--bg-card)",
                      border: "0.5px solid var(--edge-hairline)",
                      color: "var(--ink-secondary)",
                    }}
                  >
                    {shareSkillCategory}
                  </span>
                ) : null}
              </div>
              {shareSkillDisplayDesc ? (
                <p
                  className="m-0 line-clamp-2"
                  style={{ fontSize: 12, fontWeight: 400, lineHeight: 1.45, color: "var(--ink-tertiary)" }}
                >
                  {shareSkillDisplayDesc}
                </p>
              ) : null}
            </div>
          ) : null}

          {/* Search Input */}
          <div className="relative flex items-center">
            <Search
              size={13}
              className="pointer-events-none absolute left-3"
              style={{ color: "var(--ink-muted)" }}
            />
            <input
              type="text"
              autoFocus
              value={shareQuery}
              onChange={(e) => setShareQuery(e.target.value)}
              placeholder="搜索好友或群聊…"
              className="tp-input w-full"
              style={{ height: 32, paddingLeft: 30, paddingRight: shareQuery ? 28 : 10, fontSize: 12.5 }}
            />
            {shareQuery ? (
              <button
                type="button"
                aria-label="清空搜索"
                onClick={() => setShareQuery("")}
                className="absolute right-2.5 inline-flex h-4 w-4 items-center justify-center rounded-full"
                style={{ color: "var(--ink-muted)" }}
              >
                <X size={12} />
              </button>
            ) : null}
          </div>

          {/* DM Friends & Groups Thread Picker */}
          <div
            className="flex max-h-[248px] flex-col divide-y overflow-y-auto rounded-[12px]"
            style={{
              background: "var(--bg-elevated)",
              border: "0.5px solid var(--edge-hairline)",
              borderColor: "var(--edge-hairline)",
            }}
          >
            {filteredShareTargets.length === 0 ? (
              <div
                className="flex flex-col items-center justify-center gap-1 py-8 text-center"
                style={{ fontSize: 12, fontWeight: 400, color: "var(--ink-muted)" }}
              >
                <span>
                  {shareTargets.length === 0
                    ? "暂无可分享的好友私聊或群聊，可先添加好友或创建群聊"
                    : "没有匹配的好友或群聊"}
                </span>
              </div>
            ) : (
              filteredShareTargets.map((thread) => {
                const selected = effectiveShareThreadId === thread.id;
                const isGroup = thread.kind === "group";
                return (
                  <button
                    key={thread.id}
                    type="button"
                    onClick={() => {
                      setShareThreadId(thread.id);
                      setShareError(null);
                    }}
                    className="flex w-full items-center justify-between gap-3 px-3 py-2.5 text-left transition-colors hover:bg-[var(--bg-hover)]"
                    style={{
                      background: selected ? "var(--bg-subtle)" : "transparent",
                      borderColor: "var(--edge-hairline)",
                    }}
                  >
                    <div className="flex min-w-0 items-center gap-2.5">
                      <span
                        className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-[8px]"
                        style={{
                          background: selected ? "var(--ink-primary)" : "var(--bg-elevated)",
                          color: selected ? "var(--bg-canvas)" : "var(--ink-secondary)",
                          border: "0.5px solid var(--edge-hairline)",
                        }}
                      >
                        {isGroup ? <Users size={13.5} /> : <User size={13.5} />}
                      </span>
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <span
                            className="truncate"
                            style={{ fontSize: 13, fontWeight: 500, color: "var(--ink-primary)" }}
                          >
                            {thread.title}
                          </span>
                          <span
                            className="shrink-0 rounded-full px-1.5 py-0.5"
                            style={{
                              fontSize: 10,
                              fontWeight: 400,
                              lineHeight: 1.1,
                              background: "var(--bg-elevated)",
                              border: "0.5px solid var(--edge-hairline)",
                              color: "var(--ink-tertiary)",
                            }}
                          >
                            {isGroup ? "群聊" : "好友"}
                          </span>
                        </div>
                        {thread.projectName || thread.subtitle ? (
                          <div
                            className="mt-0.5 truncate"
                            style={{ fontSize: 11.5, fontWeight: 400, color: "var(--ink-muted)" }}
                          >
                            {[thread.projectName, thread.subtitle].filter(Boolean).join(" · ")}
                          </div>
                        ) : null}
                      </div>
                    </div>

                    <span
                      className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full"
                      style={{
                        background: selected ? "var(--ink-primary)" : "transparent",
                        color: selected ? "var(--bg-canvas)" : "transparent",
                        border: selected
                          ? "0.5px solid var(--ink-primary)"
                          : "0.5px solid var(--edge-hairline)",
                      }}
                    >
                      <Check size={11} strokeWidth={2.4} />
                    </span>
                  </button>
                );
              })
            )}
          </div>

          {/* Inline Error */}
          {shareError ? (
            <div
              className="rounded-[10px] px-3 py-2"
              style={{
                background: "color-mix(in srgb, var(--status-danger) 8%, transparent)",
                border: "0.5px solid color-mix(in srgb, var(--status-danger) 28%, transparent)",
                fontSize: 12,
                fontWeight: 400,
                color: "var(--status-danger)",
              }}
            >
              {shareError}
            </div>
          ) : null}

          {/* Inline Confirmation */}
          {shareConfirmed ? (
            <div
              className="flex items-center gap-2 rounded-[10px] px-3 py-2"
              style={{
                background: "color-mix(in srgb, var(--status-online) 10%, transparent)",
                border: "0.5px solid color-mix(in srgb, var(--status-online) 30%, transparent)",
                fontSize: 12,
                fontWeight: 400,
                color: "var(--ink-primary)",
              }}
            >
              <Check size={13} style={{ color: "var(--status-online)" }} className="shrink-0" />
              <span>已发送到 {shareConfirmed.threadTitle}，好友可直接一键安装</span>
            </div>
          ) : null}
        </div>
      </Modal>
    </div>
  );
}
